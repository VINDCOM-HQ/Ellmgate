import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, asc, desc, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm"
import type { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import type { BotHostRevocation } from "@vindcom/platform-core/enterprise-contracts/bot-host"
import { db } from "#db"
import { botRevocationEventTable } from "#schema"

type Writer = Pick<ReturnType<typeof db>, "insert">

export type BotRevocation = BotHostRevocation

export async function recordBotRevocation(
  tenantId: string,
  revocation: BotRevocation,
  writer: Writer = db(),
): Promise<void> {
  await writer.insert(botRevocationEventTable).values({
    tenantId,
    kind: revocation.kind,
    botHostId: "botHostId" in revocation ? revocation.botHostId : null,
    replicaId: revocation.kind === "bot_replica" ? revocation.replicaId : null,
    keyThumbprint: revocation.kind === "bot_replica" ? revocation.keyThumbprint : null,
    userId: revocation.kind === "user_offboarded" ? revocation.userId : null,
    epoch: revocation.kind === "bot_epoch" ? revocation.epoch : null,
    occurredAt: new Date(nowMs()),
  })
}

type Row = typeof botRevocationEventTable.$inferSelect
export type BotFeedKind = (typeof UserKeyDocuments.BOT_ENTRY_KINDS)[number]

export function botFeedEntry(row: Row): UserKeyDocuments.RevocationEntryV2 | null {
  const revokedAt = row.occurredAt.toISOString()
  if (row.kind === "bot_host" && row.botHostId) return { kind: "bot_host", botHostId: row.botHostId, revokedAt }
  if (row.kind === "bot_replica" && row.botHostId && row.replicaId && row.keyThumbprint) {
    return {
      kind: "bot_replica",
      botHostId: row.botHostId,
      replicaId: row.replicaId,
      keyThumbprint: row.keyThumbprint,
      revokedAt,
    }
  }
  if (row.kind === "bot_epoch" && row.botHostId && row.epoch !== null && row.epoch > 0) {
    return { kind: "bot_epoch", botHostId: row.botHostId, epoch: row.epoch, revokedAt }
  }
  if (row.kind === "user_offboarded" && row.userId) return { kind: "user_offboarded", userId: row.userId, revokedAt }
  return null
}

export function feedInstant(column: SQLWrapper): SQL {
  return sql`date_trunc('milliseconds', ${column})`
}

export async function botFeedRows(input: {
  readonly tenantId: string
  readonly range: SQL | undefined
  readonly limit: number
  readonly direction: "oldest" | "newest"
}): Promise<Row[]> {
  const t = botRevocationEventTable
  return db()
    .select()
    .from(t)
    .where(and(eq(t.tenantId, input.tenantId), input.range))
    .orderBy(
      ...(input.direction === "oldest"
        ? [asc(feedInstant(t.occurredAt)), asc(sql`${t.kind} COLLATE "C"`), asc(t.id)]
        : [desc(feedInstant(t.occurredAt)), desc(sql`${t.kind} COLLATE "C"`), desc(t.id)]),
    )
    .limit(input.limit)
}
