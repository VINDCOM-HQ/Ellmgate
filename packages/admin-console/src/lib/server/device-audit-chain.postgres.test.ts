import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { createDeviceAuditSigner } from "@vindcom/platform-core/testing/device-audit-signer"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available)
  console.warn("[device audit chain postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

const state = { tenant: "", userId: "", subject: "idp-subject-a", full: true }

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))
mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => ({
    tenantId: state.tenant,
    userId: state.subject,
    email: "member@corp.example",
    roles: [],
    session: null,
  }),
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: state.userId,
    email: "member@corp.example",
    displayName: "M",
    suspendedAt: null,
  }),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async () => ({ kind: "continue", activation: null, userKey: null, responseHeaders: {} }),
}))
mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: async () => state.full }))

type RouteModule = { POST: (event: never) => Response | Promise<Response> }

let scratch: ScratchDatabase | undefined
let eventsRoute: RouteModule
let reportsRoute: RouteModule
const appRole = `device_chain_app_${randomBytes(4).toString("hex")}`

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

const ACTOR = { entraObjectId: "engine", email: "agent@ellmgate.invalid", displayName: "Ellmgate Engine", roles: [] }
const MACHINE = { hostname: "redacted", osVersion: "linux x86_64", agentVersion: "1.4.0", agentType: "tui" }

function toolEvent(action: "denied" | "allowed", second: number) {
  return {
    eventId: action === "denied" ? 2001 : 2000,
    timestamp: `2026-12-09T00:00:${String(second).padStart(2, "0")}.000Z`,
    tenantId: "00000000-0000-0000-0000-000000000000",
    actor: ACTOR,
    machine: MACHINE,
    category: "tool_call",
    action,
    details: { sessionId: "ses_1", toolName: "bash", ruleSource: "admin" },
  }
}

function post(route: RouteModule, path: string, body: unknown, headers: Record<string, string> = {}) {
  return Promise.resolve(
    route.POST({
      request: new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { authorization: "Bearer agent", "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    } as never),
  )
}

function postRecords(deviceId: string, records: ReadonlyArray<{ sequence: number; line: string }>) {
  return post(
    eventsRoute,
    "/api/v1/device/audit-events",
    {
      deviceId,
      agentType: "tui",
      events: records.map((record) => ({ sequence: record.sequence, record: record.line })),
    },
    { "idempotency-key": randomUUID() },
  )
}

function postReport(body: Record<string, unknown>) {
  return post(reportsRoute, "/api/v1/device/audit-reports", body)
}

type ChainRow = {
  delivery: string
  last_sequence: string | null
  last_hash: string | null
  public_key: string | null
  findings: string
  last_finding: string | null
  integrity_alerts: string
  reported_records: string
  last_record_at: Date | null
  last_report_at: Date | null
  agent_type: string
  actor_id: string | null
}

async function chainRow(deviceId: string): Promise<ChainRow | undefined> {
  const [row] = await sql()<ChainRow[]>`
    SELECT * FROM "device_audit_chain" WHERE "tenant_id" = ${state.tenant} AND "device_id" = ${deviceId}
  `
  return row
}

type AuditRow = {
  action: string
  resource: string
  details: Record<string, unknown>
  chain_seq: string | null
  signature: string | null
}

async function deviceRows(deviceId: string): Promise<AuditRow[]> {
  return sql()<AuditRow[]>`
    SELECT "action", "resource", "details", "chain_seq", "signature" FROM "audit_trail"
    WHERE "tenant_id" = ${state.tenant} AND "details" ->> 'deviceId' = ${deviceId}
    ORDER BY "chain_seq"
  `
}

function deviceId(): string {
  return randomBytes(32).toString("hex")
}

describe.skipIf(!available)("device audit chain verification (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("device_chain"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    await scratch.sql.unsafe(`CREATE ROLE "${appRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await scratch.sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON "device_audit_chain" TO "${appRole}"`)
    state.tenant = await insertTenant("deployment")
    state.userId = randomUUID()
    const idempotency = await import("#lib/server/operational-log-idempotency.ts")
    idempotency.useDedupeStore(idempotency.createMemoryDedupeStore())
    eventsRoute = await import("../../routes/api/v1/device/audit-events/+server")
    reportsRoute = await import("../../routes/api/v1/device/audit-reports/+server")
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  beforeEach(() => {
    state.full = true
    state.subject = "idp-subject-a"
  })

  test("verifies signed records, stores the exact line, chains and signs the rows and advances the head", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [toolEvent("denied", 1), toolEvent("allowed", 2)])
    const response = await postRecords(device, records)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 2, duplicate: 0 } })
    const rows = await deviceRows(device)
    expect(rows.map((row) => row.action)).toEqual(["agent.tool_call.denied", "agent.tool_call.allowed"])
    expect(rows.every((row) => row.chain_seq !== null && row.signature !== null)).toBe(true)
    expect(rows[0]?.details.deviceRecord).toEqual({
      verification: "verified",
      hash: records[0]?.hash,
      prev: DeviceAuditRecord.GENESIS,
      key: signer.key,
      link: "chain_start",
      line: records[0]?.line,
    })
    expect(DeviceAuditRecord.check(String((rows[1]?.details.deviceRecord as { line: string }).line)).ok).toBe(true)
    const chain = await chainRow(device)
    expect(chain).toMatchObject({
      delivery: "records",
      last_sequence: "1",
      last_hash: records[1]?.hash,
      public_key: signer.key,
      findings: "0",
      agent_type: "tui",
      actor_id: state.userId,
    })
    expect(chain?.last_record_at).toBeInstanceOf(Date)
  })

  test("a resent batch is all duplicates and raises no finding", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [toolEvent("denied", 1), toolEvent("denied", 2)])
    expect((await postRecords(device, records)).status).toBe(202)
    const again = await postRecords(device, records)
    expect(await again.json()).toEqual({ data: { accepted: 0, duplicate: 2 } })
    const actions = (await deviceRows(device)).map((row) => row.action)
    expect(actions.filter((action) => action.startsWith("agent.audit."))).toEqual([])
    expect((await chainRow(device))?.findings).toBe("0")
  })

  test("a broken link writes one chain break row and counts the finding", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const [head] = signer.chain(0, DeviceAuditRecord.GENESIS, [toolEvent("denied", 1)])
    await postRecords(device, [head!])
    const broken = signer.record(1, "c".repeat(64), toolEvent("denied", 2))
    expect((await postRecords(device, [broken])).status).toBe(202)
    const rows = await deviceRows(device)
    expect(rows.filter((row) => row.action === "agent.audit.chain_break").map((row) => row.details.sequences)).toEqual([
      [1],
    ])
    expect(await chainRow(device)).toMatchObject({ findings: "1", last_finding: "chain_break", last_sequence: "1" })
  })

  test("on Community an allowed call is dropped but advances the head, so the next batch has no false gap", async () => {
    state.full = false
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [
      toolEvent("denied", 1),
      toolEvent("allowed", 2),
      toolEvent("allowed", 3),
      toolEvent("denied", 4),
    ])
    const first = await postRecords(device, records.slice(0, 3))
    expect(await first.json()).toEqual({ data: { accepted: 3, duplicate: 0 } })
    const second = await postRecords(device, records.slice(3))
    expect(await second.json()).toEqual({ data: { accepted: 1, duplicate: 0 } })
    const rows = await deviceRows(device)
    expect(rows.map((row) => row.action)).toEqual(["agent.tool_call.denied", "agent.tool_call.denied"])
    expect(rows[1]?.details.deviceRecord).toMatchObject({ verification: "verified", link: "linked" })
    expect(rows[1]?.details.deviceRecord).not.toHaveProperty("line")
    expect(rows[1]?.details.machine).toEqual({})
    expect(await chainRow(device)).toMatchObject({ last_sequence: "3", findings: "0" })
  })

  test("signed OS log reports advance the head, and records that follow link to it without a gap", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [
      toolEvent("denied", 1),
      toolEvent("denied", 2),
      toolEvent("denied", 3),
    ])
    const report = signer.signReport({
      deviceId: device,
      agentType: "tui",
      firstSequence: 0,
      lastSequence: 1,
      records: 2,
      integrityAlerts: 0,
      prev: DeviceAuditRecord.GENESIS,
      head: records[1]?.hash ?? null,
      key: signer.key,
    })
    const reported = await postReport(report)
    expect(reported.status).toBe(202)
    expect(await reported.json()).toEqual({ data: { recorded: true } })
    expect((await postReport(report)).status).toBe(200)
    expect(await chainRow(device)).toMatchObject({
      delivery: "reports",
      last_sequence: "1",
      reported_records: "2",
      public_key: signer.key,
    })
    expect((await postRecords(device, records.slice(2))).status).toBe(202)
    const rows = await deviceRows(device)
    expect(rows.map((row) => row.action)).toEqual(["agent.audit.os_log_report", "agent.tool_call.denied"])
    expect(rows[0]?.details).toMatchObject({ signature: "verified" })
    expect(rows[1]?.details.deviceRecord).toMatchObject({ link: "linked" })
    expect(await chainRow(device)).toMatchObject({ delivery: "records", last_sequence: "2", findings: "0" })
  })

  function window(signer: ReturnType<typeof createDeviceAuditSigner>, first: number, last: number, prev: string) {
    return {
      deviceId: signer.deviceId,
      agentType: "tui" as const,
      firstSequence: first,
      lastSequence: last,
      records: last - first + 1,
      integrityAlerts: 0,
      prev,
      head: randomBytes(32).toString("hex"),
      key: signer.key,
    }
  }

  test("an unsigned report never moves the head, re-pins the key or counts as received", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const attacker = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [toolEvent("denied", 1), toolEvent("denied", 2)])
    expect((await postRecords(device, records)).status).toBe(202)
    const forged = { ...window(attacker, 2, 3, records[1]?.hash ?? ""), integrityAlerts: 1 }
    const response = await postReport(forged)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { recorded: false } })
    expect(await chainRow(device)).toMatchObject({
      last_sequence: "1",
      last_hash: records[1]?.hash,
      public_key: signer.key,
      reported_records: "0",
      integrity_alerts: "0",
      findings: "1",
      last_finding: "report_unverified",
    })
    const actions = (await deviceRows(device)).map((row) => row.action)
    expect(actions).toContain("agent.audit.report_unverified")
    expect(actions).not.toContain("agent.audit.os_log_report")
    const next = signer.record(2, records[1]?.hash ?? "", toolEvent("denied", 3))
    expect((await postRecords(device, [next])).status).toBe(202)
    const rows = await deviceRows(device)
    expect(rows.at(-1)?.details.deviceRecord).toMatchObject({ link: "linked", key: signer.key })
    expect(rows.some((row) => row.action === "agent.audit.key_changed")).toBe(false)
  })

  test("an unsigned report that skips far ahead cannot make the real reports look like replays", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const skipped = window(signer, 1_000_000_000_000, 1_000_000_000_001, "d".repeat(64))
    expect((await postReport(skipped)).status).toBe(200)
    expect(await chainRow(device)).toMatchObject({ last_sequence: null, public_key: null })
    const real = signer.signReport(window(signer, 0, 4, DeviceAuditRecord.GENESIS))
    const response = await postReport(real)
    expect(response.status).toBe(202)
    expect(await chainRow(device)).toMatchObject({ last_sequence: "4", public_key: signer.key, reported_records: "5" })
  })

  test("a signature that does not hold is treated as unsigned", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const signed = signer.signReport(window(signer, 0, 1, DeviceAuditRecord.GENESIS))
    const tampered = { ...signed, firstSequence: 1, lastSequence: 2 }
    expect((await postReport(tampered)).status).toBe(200)
    const [row] = (await deviceRows(device)).filter((entry) => entry.action === "agent.audit.report_unverified")
    expect(row?.details).toMatchObject({ signature: "invalid", firstSequence: 1, lastSequence: 2 })
    expect(await chainRow(device)).toMatchObject({ last_sequence: null, public_key: null })
  })

  test("a report signed by another key is a key change finding and re-pins nothing", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device)
    const other = createDeviceAuditSigner(device)
    const records = signer.chain(0, DeviceAuditRecord.GENESIS, [toolEvent("denied", 1), toolEvent("denied", 2)])
    expect((await postRecords(device, records)).status).toBe(202)
    const report = other.signReport(window(other, 2, 3, records[1]?.hash ?? ""))
    const response = await postReport(report)
    expect(response.status).toBe(200)
    expect(await chainRow(device)).toMatchObject({
      last_sequence: "1",
      last_hash: records[1]?.hash,
      public_key: signer.key,
      reported_records: "0",
      findings: "1",
      last_finding: "key_changed",
    })
    const actions = (await deviceRows(device)).map((row) => row.action)
    expect(actions.filter((action) => action.startsWith("agent.audit."))).toEqual(["agent.audit.key_changed"])
  })

  test("a signed report that does not continue the head writes a report gap", async () => {
    const device = deviceId()
    const signer = createDeviceAuditSigner(device, "desktop")
    const first = signer.signReport({
      ...window(signer, 0, 4, DeviceAuditRecord.GENESIS),
      agentType: "desktop",
      integrityAlerts: 1,
    })
    expect((await postReport(first)).status).toBe(202)
    const gap = await postReport(
      signer.signReport({ ...window(signer, 8, 9, "b".repeat(64)), agentType: "desktop", integrityAlerts: 1 }),
    )
    expect(gap.status).toBe(202)
    const rows = await deviceRows(device)
    expect(rows.map((row) => row.action)).toEqual([
      "agent.audit.os_log_report",
      "agent.audit.report_gap",
      "agent.audit.os_log_report",
    ])
    expect(rows[1]?.details).toMatchObject({ expectedSequence: 5, firstSequence: 8 })
    expect(await chainRow(device)).toMatchObject({
      findings: "1",
      last_finding: "report_gap",
      integrity_alerts: "2",
      reported_records: "7",
      last_sequence: "9",
      public_key: signer.key,
    })
    const liveness = await postReport({
      ...window(signer, 0, 0, DeviceAuditRecord.GENESIS),
      agentType: "desktop",
      firstSequence: null,
      lastSequence: null,
      records: 0,
      prev: null,
      head: null,
    })
    expect(liveness.status).toBe(200)
  })

  test("a device first used by one account refuses another account's reports", async () => {
    const device = deviceId()
    await postReport({
      deviceId: device,
      agentType: "tui",
      firstSequence: null,
      lastSequence: null,
      records: 0,
      integrityAlerts: 0,
      prev: null,
      head: null,
      key: null,
    })
    state.subject = "idp-subject-b"
    const refused = await postReport({
      deviceId: device,
      agentType: "tui",
      firstSequence: null,
      lastSequence: null,
      records: 0,
      integrityAlerts: 0,
      prev: null,
      head: null,
      key: null,
    })
    expect(refused.status).toBe(403)
  })

  test("one account holds at most the device cap, and idle devices free their place", async () => {
    state.subject = "idp-subject-cap"
    const { MAX_DEVICE_CHAINS_PER_CALLER, IDLE_DEVICE_CHAIN_DAYS, DEVICE_CHAIN_LIMIT_CODE } = await import(
      "#lib/server/device-audit-chain.ts"
    )
    const liveness = (device: string) =>
      postReport({
        deviceId: device,
        agentType: "tui",
        firstSequence: null,
        lastSequence: null,
        records: 0,
        integrityAlerts: 0,
        prev: null,
        head: null,
        key: null,
      })
    const devices = Array.from({ length: MAX_DEVICE_CHAINS_PER_CALLER }, () => deviceId())
    for (const device of devices) expect((await liveness(device)).status).toBe(200)
    expect((await liveness(devices[0] ?? "")).status).toBe(200)
    const refused = await liveness(deviceId())
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain(DEVICE_CHAIN_LIMIT_CODE)
    const idle = devices[1] ?? ""
    await sql()`
      UPDATE "device_audit_chain" SET "updated_at" = now() - make_interval(days => ${IDLE_DEVICE_CHAIN_DAYS + 1})
      WHERE "tenant_id" = ${state.tenant} AND "device_id" = ${idle}
    `
    const fresh = deviceId()
    expect((await liveness(fresh)).status).toBe(200)
    expect(await chainRow(idle)).toBeUndefined()
    expect(await chainRow(fresh)).toBeDefined()
    state.subject = "idp-subject-other-cap"
    expect((await liveness(deviceId())).status).toBe(200)
  })

  test("the chain table is isolated by tenant under forced row-level security", async () => {
    const foreign = await insertTenant("foreign-control")
    const device = deviceId()
    await postReport({
      deviceId: device,
      agentType: "tui",
      firstSequence: null,
      lastSequence: null,
      records: 0,
      integrityAlerts: 0,
      prev: null,
      head: null,
      key: null,
    })
    const visible = await sql().begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
      await tx`SELECT set_config('app.tenant_id', ${foreign}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      return tx<{ device_id: string }[]>`SELECT "device_id" FROM "device_audit_chain" WHERE "device_id" = ${device}`
    })
    expect(visible).toEqual([])
    const forged = sql().begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${appRole}"`)
      await tx`SELECT set_config('app.tenant_id', ${foreign}, true)`
      await tx`SELECT set_config('app.rls_bypass', 'false', true)`
      await tx`
        INSERT INTO "device_audit_chain" ("tenant_id", "device_id", "caller", "enrollment", "agent_type", "delivery")
        VALUES (${state.tenant}, ${deviceId()}, ${"0".repeat(64)}, 'none', 'tui', 'records')
      `
    })
    await expect(forged).rejects.toThrow()
  })

  test("the rollback drops the table and its ledger row, and the migration applies again", async () => {
    const down = await readFile(
      new URL("../../../migrations/rollback/0296_device_audit_chain.down.sql", import.meta.url),
      "utf8",
    )
    for (const statement of down.split("--> statement-breakpoint")) {
      if (statement.trim().length > 0) await sql().unsafe(statement)
    }
    const [dropped] = await sql()<
      { present: boolean }[]
    >`SELECT to_regclass('device_audit_chain') IS NOT NULL AS present`
    expect(dropped?.present).toBe(false)
    expect(await sql()`SELECT 1 FROM "__migrations" WHERE "name" = '0296_device_audit_chain'`).toHaveLength(0)
    await scratch?.migrate()
    const [restored] = await sql()<{ present: boolean; forced: boolean }[]>`
      SELECT to_regclass('device_audit_chain') IS NOT NULL AS present,
             (SELECT relforcerowsecurity FROM pg_class WHERE relname = 'device_audit_chain') AS forced
    `
    expect(restored).toEqual({ present: true, forced: true })
  })
})
