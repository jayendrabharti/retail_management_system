"use server";

import type { Prisma } from "@prisma/client";
import { z } from "zod";
import prisma from "@/prisma/client";
import { warehouseIdentity } from "@/lib/current-warehouse-access";
import { listExternalNavigation, resolveTabActor } from "@/lib/external-tabs/access";
import { externalTabCapabilities, externalTabRoles } from "@/lib/external-tabs/contracts";
import { ExternalTabError, externalTabPolicy, validateExternalDestination } from "@/lib/external-tabs/destination";

const reference = z.string().min(1).max(160);
const tabId = z.string().uuid();
const revision = z.number().int().positive();
const target = z.object({ businessId: reference, id: tabId, revision });
const save = z.object({
  businessId: reference, id: tabId.optional(), requestId: tabId.optional(), revision: revision.optional(),
  label: z.string().trim().min(1, "Enter a tab label").max(50).regex(/^[^\u0000-\u001f\u007f]+$/u, "Enter a single-line label"),
  destination: z.string().trim().min(1, "Enter a destination URL").max(1000),
  mode: z.enum(["LINK", "EMBED"]),
  allMembers: z.boolean(),
  roles: z.array(z.enum(externalTabRoles)).max(externalTabRoles.length),
  memberIds: z.array(reference).max(100),
  warehouseId: reference.optional(),
  capability: z.enum(externalTabCapabilities).optional(),
}).superRefine((data, context) => {
  const reject = (message: string) => context.addIssue({ code: z.ZodIssueCode.custom, message });
  if (data.id ? !data.revision : !data.requestId) reject("Reload tab settings and try again");
  if (!data.allMembers && !data.roles.length && !data.memberIds.length) reject("Select a role or a named member");
  if (!!data.warehouseId !== !!data.capability) reject("Select both a warehouse and its required capability");
});

async function execute<T>(operation: () => Promise<T>) {
  try { return { data: await operation(), error: null }; }
  catch (error) {
    if (error instanceof z.ZodError) return { data: null, error: error.issues[0].message };
    if (error instanceof ExternalTabError) return { data: null, error: error.message };
    return { data: null, error: "External tabs could not be updated or loaded. Try again." };
  }
}

async function identity(businessId: string) {
  const session = await warehouseIdentity();
  if (businessId !== session.businessId || !session.userId) throw new ExternalTabError("Select an authorized business to access external tabs");
  return session;
}

async function admin(tx: Prisma.TransactionClient, session: Awaited<ReturnType<typeof identity>>) {
  const actor = await resolveTabActor(tx, session);
  if (!actor.isAdmin) throw new ExternalTabError("Only a business administrator can manage external tabs");
  return actor;
}

async function write<T>(businessId: string, operation: (tx: Prisma.TransactionClient) => Promise<T>) {
  const session = await identity(businessId);
  return prisma.$transaction(async (tx) => {
    await admin(tx, session);
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${"external-tabs:" + businessId}, 0))`;
    await admin(tx, session);
    return operation(tx);
  });
}

async function currentTab(tx: Prisma.TransactionClient, data: z.input<typeof target>) {
  const row = await tx.externalTab.findFirst({ where: { id: data.id, businessId: data.businessId, removedAt: null } });
  if (!row) throw new ExternalTabError("Tab not found or access denied");
  if (row.revision !== data.revision) throw new ExternalTabError("This tab changed. Refresh settings and try again");
  return row;
}

export async function getExternalNavigationAction(input: { businessId: string }) {
  return execute(async () => {
    const session = await identity(reference.parse(input.businessId));
    return listExternalNavigation(await resolveTabActor(prisma, session));
  });
}

export async function getExternalTabSettingsAction(input: { businessId: string }) {
  return execute(async () => {
    const businessId = reference.parse(input.businessId);
    await admin(prisma, await identity(businessId));
    const [tabs, members, warehouses] = await Promise.all([
      prisma.externalTab.findMany({ where: { businessId, removedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] }),
      prisma.businessUser.findMany({
        where: { businessId, isActive: true, user: { isActive: true } },
        select: { id: true, role: true, user: { select: { fullName: true } } },
        orderBy: [{ user: { fullName: "asc" } }, { id: "asc" }],
      }),
      prisma.warehouse.findMany({ where: { businessId }, select: { id: true, code: true, name: true }, orderBy: { name: "asc" } }),
    ]);
    const policy = externalTabPolicy();
    return {
      tabs: tabs.map((tab) => {
        let policyError: string | null = null;
        try { validateExternalDestination(tab.destination, tab.mode, policy); }
        catch (error) {
          if (!(error instanceof ExternalTabError)) throw error;
          policyError = error.message;
        }
        return { ...tab, policyError };
      }),
      members, warehouses, linkOrigins: [...policy.links], embedOrigins: [...policy.embeds], localFixture: policy.local,
    };
  });
}

export async function saveExternalTabAction(input: z.input<typeof save>) {
  return execute(async () => {
    const data = save.parse(input);
    return write(data.businessId, async (tx) => {
      const destination = validateExternalDestination(data.destination, data.mode).href;
      const roles = data.allMembers ? [] : [...new Set(data.roles)];
      const memberIds = data.allMembers ? [] : [...new Set(data.memberIds)];
      if (memberIds.length && await tx.businessUser.count({
        where: { id: { in: memberIds }, businessId: data.businessId, isActive: true, user: { isActive: true } },
      }) !== memberIds.length) throw new ExternalTabError("A selected member is unavailable in this business");
      if (data.warehouseId && !await tx.warehouse.findFirst({
        where: { id: data.warehouseId, businessId: data.businessId }, select: { id: true },
      })) throw new ExternalTabError("Warehouse not found in this business");
      const fields = {
        label: data.label, destination, mode: data.mode, allMembers: data.allMembers,
        roles, memberIds, warehouseId: data.warehouseId ?? null, capability: data.capability ?? null,
      };
      if (data.id && data.revision) {
        const tab = await currentTab(tx, { businessId: data.businessId, id: data.id, revision: data.revision });
        return tx.externalTab.update({
          where: { id: tab.id }, data: { ...fields, revision: { increment: 1 } }, select: { id: true },
        });
      }
      const existing = await tx.externalTab.findUnique({ where: { id: data.requestId }, select: { id: true, businessId: true, removedAt: true } });
      if (existing) {
        if (existing.businessId !== data.businessId || existing.removedAt) throw new ExternalTabError("Reload settings before creating another tab");
        return { id: existing.id };
      }
      const { _count, _max } = await tx.externalTab.aggregate({
        where: { businessId: data.businessId, removedAt: null }, _count: true, _max: { position: true },
      });
      if (_count >= 40) throw new ExternalTabError("Remove an existing tab before adding another. The limit is 40 per business");
      return tx.externalTab.create({
        data: { ...fields, id: data.requestId!, businessId: data.businessId, position: (_max.position ?? 0) + 1 },
        select: { id: true },
      });
    });
  });
}

const change = target.extend({ change: z.enum(["ENABLE", "DISABLE", "UP", "DOWN", "REMOVE"]) });

export async function changeExternalTabAction(input: z.input<typeof change>) {
  return execute(async () => {
    const data = change.parse(input);
    return write(data.businessId, async (tx) => {
      const row = await currentTab(tx, data);
      if (data.change === "UP" || data.change === "DOWN") {
        const up = data.change === "UP";
        const neighbor = await tx.externalTab.findFirst({
          where: { businessId: data.businessId, removedAt: null, position: up ? { lt: row.position } : { gt: row.position } },
          orderBy: { position: up ? "desc" : "asc" },
          select: { id: true, position: true },
        });
        if (neighbor) {
          await tx.externalTab.update({ where: { id: neighbor.id }, data: { position: row.position, revision: { increment: 1 } } });
          await tx.externalTab.update({ where: { id: row.id }, data: { position: neighbor.position, revision: { increment: 1 } } });
        }
      } else {
        const enabled = data.change === "ENABLE";
        if (enabled) validateExternalDestination(row.destination, row.mode);
        await tx.externalTab.update({
          where: { id: row.id },
          data: { enabled, revision: { increment: 1 }, ...(data.change === "REMOVE" ? { removedAt: new Date() } : {}) },
        });
      }
      return { id: row.id };
    });
  });
}
