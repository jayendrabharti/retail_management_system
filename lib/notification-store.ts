import "server-only";
import type { Prisma } from "@prisma/client";

export function saveBusinessNotification(
  db: Prisma.TransactionClient, data: Prisma.NotificationUncheckedCreateInput,
) {
  return data.id
    ? db.notification.upsert({ where: { id: data.id }, create: data, update: {} })
    : db.notification.create({ data });
}
