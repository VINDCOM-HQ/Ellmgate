import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { db, withTenantDbTransaction, type Database } from "#db"
import { auditIngestReceiptTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { internalData } from "#lib/server/internal-reply.ts"
import type { InternalIngest } from "#lib/server/internal-ingest.ts"

export const AuditIngestReply = z.strictObject({ accepted: z.number().int().nonnegative() })
export type AuditIngestReply = z.infer<typeof AuditIngestReply>

export type AuditWriter = Pick<Database, "insert">

export type AuditReceiptKey = {
  readonly tenantId: string
  readonly route: string
  readonly idempotencyKey: string
  readonly fingerprint: string
}

export type AuditReceiptOutcome = { readonly reply: AuditIngestReply; readonly replayed: boolean }

export type AuditWrite = (writer: AuditWriter) => Promise<AuditIngestReply>

export interface AuditReceiptStore {
  once(key: AuditReceiptKey, write: AuditWrite): Promise<AuditReceiptOutcome>
}

const REUSED_MESSAGE = "This Idempotency-Key was already used for a different request"

function replayStored(key: AuditReceiptKey, fingerprint: string, reply: unknown): AuditReceiptOutcome {
  if (fingerprint !== key.fingerprint) throw new ApiError(409, REUSED_MESSAGE, "idempotency_key_reused")
  return { reply: AuditIngestReply.parse(reply), replayed: true }
}

function sameReceipt(key: AuditReceiptKey) {
  const t = auditIngestReceiptTable
  return and(eq(t.tenantId, key.tenantId), eq(t.route, key.route), eq(t.idempotencyKey, key.idempotencyKey))
}

export const postgresAuditReceiptStore: AuditReceiptStore = {
  async once(key, write) {
    const t = auditIngestReceiptTable
    return withTenantDbTransaction(key.tenantId, async (tx) => {
      const claimed = await tx
        .insert(t)
        .values({
          tenantId: key.tenantId,
          route: key.route,
          idempotencyKey: key.idempotencyKey,
          fingerprint: key.fingerprint,
        })
        .onConflictDoNothing()
        .returning({ route: t.route })
      if (claimed.length === 0) {
        const [stored] = await tx
          .select({ fingerprint: t.fingerprint, reply: t.reply })
          .from(t)
          .where(sameReceipt(key))
          .limit(1)
        if (!stored) throw new Error("the stored audit receipt could not be read")
        return replayStored(key, stored.fingerprint, stored.reply)
      }
      const reply = AuditIngestReply.parse(await write(tx))
      await tx.update(t).set({ reply }).where(sameReceipt(key))
      return { reply, replayed: false }
    })
  },
}

export function createMemoryAuditReceiptStore(): AuditReceiptStore & { readonly size: () => number } {
  const receipts = new Map<string, { fingerprint: string; reply: AuditIngestReply }>()
  const id = (key: AuditReceiptKey) => `${key.tenantId}\u001e${key.route}\u001e${key.idempotencyKey}`
  return {
    size: () => receipts.size,
    async once(key, write) {
      const stored = receipts.get(id(key))
      if (stored) return replayStored(key, stored.fingerprint, stored.reply)
      const reply = AuditIngestReply.parse(await write(db()))
      receipts.set(id(key), { fingerprint: key.fingerprint, reply })
      return { reply, replayed: false }
    },
  }
}

const state: { store: AuditReceiptStore } = { store: postgresAuditReceiptStore }

export function useAuditReceiptStore(store: AuditReceiptStore): void {
  state.store = store
}

export async function recordAuditOnce<T>(
  routeId: string,
  tenantId: string,
  ingest: InternalIngest<T>,
  write: (writer: AuditWriter, body: T) => Promise<AuditIngestReply>,
): Promise<AuditReceiptOutcome> {
  const route = ConsoleGatewayContract.route(routeId)
  if (!route.idempotencyKey) throw new Error(`internal route ${routeId} does not honour an Idempotency-Key`)
  return state.store.once(
    { tenantId, route: routeId, idempotencyKey: ingest.idempotencyKey, fingerprint: ingest.fingerprint },
    (writer) => write(writer, ingest.body),
  )
}

export function answerAuditOutcome(routeId: string, outcome: AuditReceiptOutcome): Response {
  return internalData(routeId, outcome.reply, outcome.replayed ? 200 : undefined)
}

export async function answerAuditIngest<T>(
  routeId: string,
  tenantId: string,
  ingest: InternalIngest<T>,
  write: (writer: AuditWriter, body: T) => Promise<AuditIngestReply>,
): Promise<Response> {
  return answerAuditOutcome(routeId, await recordAuditOnce(routeId, tenantId, ingest, write))
}
