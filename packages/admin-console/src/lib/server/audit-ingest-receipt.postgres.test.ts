import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[audit ingest receipts postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const state = { tenant: "" }

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {},
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => state.tenant,
}))

type RouteModule = { POST: (event: never) => Promise<Response> }

let scratch: ScratchDatabase | undefined
let deleteRoute: RouteModule
let droppedRoute: RouteModule
let Receipts: typeof import("./audit-ingest-receipt")
const appRole = `audit_receipt_app_${randomBytes(4).toString("hex")}`

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

function deleteEvent(requestId: string) {
  return {
    requestId,
    action: "gateway.session.delete",
    userId: randomUUID(),
    sessionsDeleted: 1,
    sharedCopiesRemoved: 0,
    scope: "one",
  }
}

function droppedEvent(requestId: string) {
  return {
    requestId,
    action: "gateway.audit.dropped",
    dropped: 2,
    firstDroppedAt: "2026-12-01T10:00:00Z",
    lastDroppedAt: "2026-12-01T10:00:05Z",
    entries: [
      {
        kind: "chat_outcome",
        reason: "outbox_full",
        dropped: 2,
        firstDroppedAt: "2026-12-01T10:00:00Z",
        lastDroppedAt: "2026-12-01T10:00:05Z",
      },
    ],
  }
}

function post(route: RouteModule, path: string, body: unknown, key: string): Promise<Response> {
  return route.POST({
    request: new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { authorization: "Bearer gateway", "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(body),
    }),
  } as never)
}

const DELETE_PATH = "/internal/v1/gateway/session-delete-audit-events"

async function auditRows(tenantId: string, action: string): Promise<{ chain_seq: string | null }[]> {
  return sql()<{ chain_seq: string | null }[]>`
    SELECT "chain_seq" FROM "audit_trail" WHERE "tenant_id" = ${tenantId} AND "action" = ${action}
  `
}

async function receiptCount(tenantId: string, key: string): Promise<number> {
  const [row] = await sql()<{ count: string }[]>`
    SELECT count(*)::text AS count FROM "audit_ingest_receipt" WHERE "tenant_id" = ${tenantId} AND "idempotency_key" = ${key}
  `
  return Number(row?.count ?? "0")
}

describe.skipIf(!available)("durable audit ingest receipts (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("audit_receipt"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    await scratch.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await scratch.sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "audit_ingest_receipt" TO "${appRole}"`)
    state.tenant = await insertTenant("deployment")
    Receipts = await import("./audit-ingest-receipt")
    deleteRoute = await import("../../routes/internal/v1/gateway/session-delete-audit-events/+server")
    droppedRoute = await import("../../routes/internal/v1/gateway/audit-dropped-events/+server")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("a replay long after the first delivery answers the original reply and writes no second row", async () => {
    const event = deleteEvent(randomUUID())
    const key = randomUUID()
    const first = await post(deleteRoute, DELETE_PATH, event, key)
    expect(first.status).toBe(202)
    const firstBody = await first.json()
    await sql()`UPDATE "audit_ingest_receipt" SET "created_at" = now() - interval '30 days' WHERE "idempotency_key" = ${key}`
    const replay = await post(deleteRoute, DELETE_PATH, event, key)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(firstBody)
    const rows = (await auditRows(state.tenant, "gateway.session.delete")).length
    expect(rows).toBe(1)
    expect(await receiptCount(state.tenant, key)).toBe(1)
  })

  test("the same key with a different body is refused and writes nothing", async () => {
    const event = deleteEvent(randomUUID())
    const key = randomUUID()
    expect((await post(deleteRoute, DELETE_PATH, event, key)).status).toBe(202)
    const before = (await auditRows(state.tenant, "gateway.session.delete")).length
    const reused = await post(deleteRoute, DELETE_PATH, { ...event, sessionsDeleted: 2 }, key)
    expect(reused.status).toBe(409)
    expect(reused.headers.get("x-ellmgate-error-code") ?? (await reused.json()).error?.code).toBe(
      "idempotency_key_reused",
    )
    expect((await auditRows(state.tenant, "gateway.session.delete")).length).toBe(before)
  })

  test("concurrent deliveries of one event write one chained row and every caller gets a success", async () => {
    const requestId = randomUUID()
    const key = randomUUID()
    const before = (await auditRows(state.tenant, "gateway.audit.dropped")).length
    const answers = await Promise.all(
      Array.from({ length: 6 }, () =>
        post(droppedRoute, "/internal/v1/gateway/audit-dropped-events", droppedEvent(requestId), key),
      ),
    )
    const statuses = answers.map((answer) => answer.status).sort()
    expect(statuses).toEqual([200, 200, 200, 200, 200, 202])
    const rows = await auditRows(state.tenant, "gateway.audit.dropped")
    expect(rows.length).toBe(before + 1)
    expect(rows.every((row) => row.chain_seq !== null)).toBe(true)
  })

  test("a failed write leaves no receipt, so the retry records the event", async () => {
    const key = randomUUID()
    const ingest = { body: { n: 1 }, idempotencyKey: key, fingerprint: "fingerprint-a" }
    const failing = Receipts.recordAuditOnce("gateway.sessionDeleteAuditEvents", state.tenant, ingest, async () => {
      throw new Error("audit write failed")
    })
    await expect(failing).rejects.toThrow("audit write failed")
    expect(await receiptCount(state.tenant, key)).toBe(0)
    const retried = await Receipts.recordAuditOnce(
      "gateway.sessionDeleteAuditEvents",
      state.tenant,
      ingest,
      async () => ({ accepted: 1 }),
    )
    expect(retried).toEqual({ reply: { accepted: 1 }, replayed: false })
    expect(await receiptCount(state.tenant, key)).toBe(1)
  })

  test("receipts are scoped per tenant and per route", async () => {
    const foreign = await insertTenant("foreign-control")
    const key = randomUUID()
    const ingest = { body: {}, idempotencyKey: key, fingerprint: "fingerprint-b" }
    const write = async () => ({ accepted: 1 })
    expect(await Receipts.recordAuditOnce("gateway.audit", state.tenant, ingest, write)).toMatchObject({
      replayed: false,
    })
    expect(await Receipts.recordAuditOnce("gateway.audit", foreign, ingest, write)).toMatchObject({ replayed: false })
    expect(
      await Receipts.recordAuditOnce("gateway.toolApprovalAuditEvents", state.tenant, ingest, write),
    ).toMatchObject({ replayed: false })
    expect(await Receipts.recordAuditOnce("gateway.audit", state.tenant, ingest, write)).toMatchObject({
      replayed: true,
    })

    const visible = await sql().begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
      await tx`SELECT set_config('app.tenant_id', ${foreign}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      return tx<
        { tenant_id: string }[]
      >`SELECT "tenant_id" FROM "audit_ingest_receipt" WHERE "idempotency_key" = ${key}`
    })
    expect(visible.map((row) => row.tenant_id)).toEqual([foreign])

    const forged = sql().begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
      await tx`SELECT set_config('app.tenant_id', ${foreign}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      await tx`
        INSERT INTO "audit_ingest_receipt" ("tenant_id", "route", "idempotency_key", "fingerprint")
        VALUES (${state.tenant}, 'gateway.audit', ${randomUUID()}, 'forged')
      `
    })
    await expect(forged).rejects.toThrow()
  })
})
