import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { lockBusinessStock } from "@/lib/warehouse-access";

type DB = Prisma.TransactionClient;
type TransactionDB = DB & { $transaction: <T>(operation: (tx: DB) => Promise<T>) => Promise<T> };
export const activeCustomer = { isActive: true, type: { in: ["CUSTOMER", "BOTH"] }, business: { isActive: true } } satisfies Prisma.PartyWhereInput;
export const portalToken = /^[A-Za-z0-9_-]{43}$/;
export const portalId = /^[A-Za-z0-9:_-]{1,100}$/;
export const portalEmail = (value: string) => value.trim().toLowerCase();
export type VerifiedIdentity = { id: string; email: string };

export class PortalError extends Error {}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const inviteError = () => new PortalError("This invitation is invalid, expired, or revoked. Ask your seller for a new link.");

export function portalOrigin() {
  try {
    const url = new URL(process.env.SEED_PORTAL_ORIGIN ?? "http://127.0.0.1:3000");
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        (url.protocol !== "https:" && url.origin !== "http://127.0.0.1:3000")) throw new Error();
    return url.origin;
  } catch {
    throw new PortalError("The customer portal address needs configuration.");
  }
}

export async function makeInvite(tx: DB, scope: { businessId: string; partyId: string; createdBy: string; hours: number }) {
  const { businessId, partyId, createdBy, hours } = scope;
  const party = await tx.party.findFirst({ where: { id: partyId, businessId, ...activeCustomer }, select: { email: true } });
  if (!party?.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(party.email.trim()) || party.email.length > 254) {
    throw new PortalError("Set a valid email on this active customer before inviting them.");
  }
  const email = portalEmail(party.email);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + hours * 3600000);
  await tx.customerPortalInvite.updateMany({ where: { businessId, partyId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() } });
  const invitation = await tx.customerPortalInvite.create({
    data: { businessId, partyId, createdBy, email, tokenHash: hashToken(token), expiresAt },
    select: { id: true },
  });
  return { id: invitation.id, token, expiresAt, email };
}

export async function readInvite(db: DB, token: string) {
  if (!portalToken.test(token)) throw inviteError();
  const row = await db.customerPortalInvite.findUnique({ where: { tokenHash: hashToken(token) }, include: {
    party: { select: { isActive: true, type: true, email: true, business: { select: { isActive: true } } } },
  } });
  if (!row || row.revokedAt || row.expiresAt <= new Date() || !row.party.isActive || !row.party.business.isActive ||
      row.party.type === "SUPPLIER" || portalEmail(row.party.email ?? "") !== row.email) throw inviteError();
  return row;
}

export async function enroll(db: TransactionDB, token: string, identity: VerifiedIdentity) {
  const invitation = await readInvite(db, token);
  return db.$transaction(async (tx) => {
    await lockBusinessStock(tx, invitation.businessId);
    const row = await readInvite(tx, token);
    if (identity.email !== row.email || (row.acceptedBy && row.acceptedBy !== identity.id)) {
      throw new PortalError("Sign in with the verified email that received this invitation.");
    }
    const key = { businessId: row.businessId, authUserId: identity.id };
    const existing = await tx.customerPortalMember.findUnique({ where: { businessId_authUserId: key } });
    if (row.acceptedAt) {
      if (existing && !existing.revokedAt && existing.partyId === row.partyId && existing.email === identity.email) return existing;
      throw inviteError();
    }
    if (existing && existing.partyId !== row.partyId) {
      throw new PortalError("This sign-in is already linked to another customer account at this seller. Contact the seller.");
    }
    const member = existing ? await tx.customerPortalMember.update({ where: { id: existing.id },
      data: { email: row.email, revokedAt: null } }) : await tx.customerPortalMember.create({
      data: { ...key, partyId: row.partyId, email: row.email },
    });
    await tx.customerPortalInvite.update({ where: { id: row.id },
      data: { acceptedAt: new Date(), acceptedBy: identity.id } });
    return member;
  });
}

export async function portalAccounts(db: DB, identity: VerifiedIdentity) {
  const rows = await db.customerPortalMember.findMany({ where: {
    authUserId: identity.id, email: identity.email, revokedAt: null, party: activeCustomer,
  }, orderBy: { createdAt: "asc" }, select: { id: true, businessId: true, partyId: true, email: true, displayName: true,
    party: { select: { name: true, email: true, business: { select: { name: true } } } },
  } });
  return rows.filter((row) => portalEmail(row.party.email ?? "") === identity.email);
}

export async function requirePortalAccount(db: DB, identity: VerifiedIdentity, shop: string) {
  if (!portalId.test(shop)) throw new PortalError("Customer access is unavailable.");
  const account = (await portalAccounts(db, identity)).find(({ businessId }) => businessId === shop);
  if (!account) throw new PortalError("Customer access is unavailable.");
  return account;
}

export async function revokePartyPortalAccess(tx: DB, businessId: string, partyId: string) {
  const revokedAt = new Date();
  await tx.customerPortalMember.updateMany({ where: { businessId, partyId, revokedAt: null }, data: { revokedAt } });
  await tx.customerPortalInvite.updateMany({ where: { businessId, partyId, revokedAt: null }, data: { revokedAt } });
}

export async function revokeMember(tx: DB, businessId: string, memberId: string) {
  const member = await tx.customerPortalMember.findFirst({ where: { id: memberId, businessId }, select: { partyId: true, email: true } });
  if (!member) throw new PortalError("Customer access was not found.");
  const revokedAt = new Date();
  await tx.customerPortalMember.updateMany({ where: { id: memberId, businessId, revokedAt: null }, data: { revokedAt } });
  await tx.customerPortalInvite.updateMany({ where: { businessId, ...member, acceptedAt: null, revokedAt: null }, data: { revokedAt } });
}

