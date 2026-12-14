import "server-only";

import type { IntegrationJob, Prisma, PrismaClient } from "@prisma/client";

type Tx = Prisma.TransactionClient;
export type JobResult = { outcome: "success" | "retry" | "fail"; code: string; httpStatus?: number; retryAfterMs?: number };
type Handler = {
  run: (tx: Tx, job: IntegrationJob) => Promise<JobResult>;
  onFinalFailure?: (tx: Tx, job: IntegrationJob) => Promise<void>;
  retryExpiredLease?: boolean;
};
type Claimed = { id: string; businessId: string; queueId: string; token: string };
const retryDelays = [10_000, 30_000, 120_000];
const leaseMs = 45_000;

export async function lockIntegrationQueue(tx: Tx, businessId: string, queueId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"integration-queue:" + businessId + ":" + queueId}, 0))`;
}

async function finish(tx: Tx, handler: Handler, job: IntegrationJob, result: JobResult) {
  const baseDelay = result.outcome === "retry" ? retryDelays[job.attemptsUsed - 1] : undefined;
  const retryDelay = baseDelay === undefined ? undefined : Math.max(baseDelay, result.retryAfterMs ?? 0);
  const successful = result.outcome === "success";
  const status = successful ? "SUCCEEDED" : retryDelay ? "READY" : "FAILED";
  const now = new Date();
  await tx.integrationJobAttempt.update({
    where: { id: job.leaseToken! }, data: {
      finishedAt: now, status: result.code === "LEASE_EXPIRED" ? "LEASE_EXPIRED" : successful ? "SUCCEEDED" : retryDelay ? "RETRY" : "FAILED",
      code: result.code, httpStatus: result.httpStatus,
    },
  });
  await tx.integrationJob.update({
    where: { id: job.id }, data: {
      status, nextRunAt: retryDelay ? new Date(now.getTime() + retryDelay) : job.nextRunAt,
      leaseUntil: null, leaseToken: null, resultCode: result.code,
    },
  });
  if (status === "FAILED") await handler.onFinalFailure?.(tx, job);
}

export async function claimIntegrationJob(
  db: PrismaClient, handlers: Record<string, Handler>, businessId?: string,
): Promise<Claimed | "recovered" | null> {
  const kinds = Object.keys(handlers);
  return db.$transaction(async (tx) => {
    const [picked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT j.id FROM integration_jobs j
      JOIN integration_queues q ON q.id = j."queueId" AND q."businessId" = j."businessId"
      WHERE NOT q.paused AND j.kind = ANY(${kinds}::text[])
        AND q."businessId" = COALESCE(${businessId ?? null}::text, q."businessId")
        AND ((j.status = 'READY' AND j."nextRunAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
          OR (j.status = 'RUNNING' AND j."leaseUntil" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))
      ORDER BY CASE WHEN j.status = 'RUNNING' THEN j."leaseUntil" ELSE j."nextRunAt" END, j.id
      FOR UPDATE OF j SKIP LOCKED LIMIT 1
    `;
    if (!picked) return null;
    const job = await tx.integrationJob.findUniqueOrThrow({ where: { id: picked.id } });
    if (job.status === "RUNNING") {
      const handler = handlers[job.kind];
      await finish(tx, handler, job, { outcome: handler.retryExpiredLease === false ? "fail" : "retry", code: "LEASE_EXPIRED" });
      return "recovered";
    }
    const attempt = await tx.integrationJobAttempt.create({
      data: { jobId: job.id, cycle: job.cycle, startedAt: new Date() },
      select: { id: true },
    });
    await tx.integrationJob.update({
      where: { id: job.id }, data: {
        status: "RUNNING", leaseUntil: new Date(Date.now() + leaseMs), leaseToken: attempt.id,
        attemptsUsed: { increment: 1 },
      },
    });
    return { id: job.id, businessId: job.businessId, queueId: job.queueId, token: attempt.id };
  });
}

export async function runClaimedJob(db: PrismaClient, handlers: Record<string, Handler>, claim: Claimed) {
  await db.$transaction(async (tx) => {
    await lockIntegrationQueue(tx, claim.businessId, claim.queueId);
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM integration_jobs WHERE id = ${claim.id}
        AND "businessId" = ${claim.businessId} AND "queueId" = ${claim.queueId}
        AND status = 'RUNNING' AND "leaseToken" = ${claim.token}
        AND "leaseUntil" > (clock_timestamp() AT TIME ZONE 'UTC')
      FOR UPDATE
    `;
    if (!locked.length) return;
    const job = await tx.integrationJob.findUniqueOrThrow({ where: { id: claim.id }, include: { queue: true } });
    if (job.queue.paused) {
      await tx.integrationJobAttempt.update({
        where: { id: claim.token }, data: { finishedAt: new Date(), status: "DEFERRED" },
      });
      await tx.integrationJob.update({
        where: { id: job.id }, data: {
          status: "READY", attemptsUsed: { decrement: 1 }, leaseUntil: null, leaseToken: null,
        },
      });
      return;
    }
    // The queue lock makes pause and configuration changes wait until the bounded call finishes.
    const handler = handlers[job.kind];
    await finish(tx, handler, job, await handler.run(tx, job));
  }, { timeout: 20_000 });
}

export async function runNextIntegrationJob(db: PrismaClient, handlers: Record<string, Handler>, businessId?: string) {
  const claim = await claimIntegrationJob(db, handlers, businessId);
  if (claim && claim !== "recovered") await runClaimedJob(db, handlers, claim);
  return claim !== null;
}
