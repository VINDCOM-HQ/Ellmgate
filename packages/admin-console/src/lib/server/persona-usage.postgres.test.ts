import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[persona usage postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const TENANT = randomUUID()
const OTHER = randomUUID()
const ADA = randomUUID()
const BEN = randomUUID()
const FOREIGN_USER = randomUUID()
const ENG = randomUUID()
const OPS = randomUUID()
const ADA_REVIEW = randomUUID()
const ADA_BUILD = randomUUID()
const BEN_REVIEW = randomUUID()
const FOREIGN_SESSION = randomUUID()

let scratch: ScratchDatabase | undefined
let PersonaUsage: typeof import("./persona-usage").PersonaUsage

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

type Event = {
  readonly tenant?: string
  readonly user: string
  readonly department?: string | null
  readonly session: string | null
  readonly source: string | null
  readonly at: string
  readonly cost: number
  readonly input?: number
}

async function insertEvent(event: Event): Promise<void> {
  await (await sql())`
    INSERT INTO token_usage_event (tenant_id, user_id, department_id, session_id, usage_source, model, provider,
      input_tokens, output_tokens, cost_micro_cents, event_time)
    VALUES (${event.tenant ?? TENANT}, ${event.user}, ${event.department ?? null}, ${event.session}, ${event.source},
      'model-a', 'provider-a', ${event.input ?? 100}, 10, ${event.cost}, ${event.at})
  `
}

async function seed(): Promise<void> {
  const db = await sql()
  for (const id of [TENANT, OTHER]) {
    await db`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${id}, ${`Usage ${id}`}, ${`usage-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    `
  }
  for (const [id, tenant] of [[ADA, TENANT], [BEN, TENANT], [FOREIGN_USER, OTHER]] as const) {
    await db`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name, enabled)
      VALUES (${id}, ${tenant}, ${id}, ${id}, ${`${id}@example.test`}, ${id}, true)
    `
  }
  for (const [id, code] of [[ENG, "ENG"], [OPS, "OPS"]] as const) {
    await db`INSERT INTO department (id, tenant_id, name, code, cost_centre, path) VALUES (${id}, ${TENANT}, ${code}, ${code}, ${code}, ${`/${code}`})`
  }
  for (const [id, tenant, user, persona] of [
    [ADA_REVIEW, TENANT, ADA, "reviewer"],
    [ADA_BUILD, TENANT, ADA, "build"],
    [BEN_REVIEW, TENANT, BEN, "reviewer"],
    [FOREIGN_SESSION, OTHER, FOREIGN_USER, "reviewer"],
  ] as const) {
    await db`INSERT INTO chat_session (id, tenant_id, user_id, persona) VALUES (${id}, ${tenant}, ${user}, ${persona})`
  }
  await insertEvent({ user: ADA, department: ENG, session: ADA_REVIEW, source: "console_assistant", at: "2026-12-01T10:00:00Z", cost: 100 })
  await insertEvent({ user: ADA, department: ENG, session: ADA_REVIEW, source: "console_assistant", at: "2026-12-02T10:00:00Z", cost: 50 })
  await insertEvent({ user: ADA, department: ENG, session: ADA_BUILD, source: "admin_chat", at: "2026-12-02T11:00:00Z", cost: 30 })
  await insertEvent({ user: BEN, department: OPS, session: BEN_REVIEW, source: "console_assistant", at: "2026-12-02T12:00:00Z", cost: 20 })
  await insertEvent({ user: ADA, department: ENG, session: randomUUID(), source: "tui", at: "2026-12-02T13:00:00Z", cost: 1000 })
  await insertEvent({ user: ADA, department: ENG, session: ADA_REVIEW, source: "tui", at: "2026-12-02T14:00:00Z", cost: 7 })
  await insertEvent({ user: BEN, department: OPS, session: ADA_REVIEW, source: "console_assistant", at: "2026-12-02T15:00:00Z", cost: 9 })
  await insertEvent({ user: ADA, department: ENG, session: FOREIGN_SESSION, source: "console_assistant", at: "2026-12-02T16:00:00Z", cost: 11 })
  await insertEvent({ user: ADA, department: ENG, session: ADA_REVIEW, source: "console_assistant", at: "2026-11-20T10:00:00Z", cost: 500 })
  await insertEvent({ tenant: OTHER, user: FOREIGN_USER, session: FOREIGN_SESSION, source: "console_assistant", at: "2026-12-02T10:00:00Z", cost: 900 })
}

const RANGE = { from: "2026-12-01", to: "2026-12-31" }
const everyone = { tenantId: TENANT, departmentIds: null }

describe.skipIf(!available)("PersonaUsage.report (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("persona_usage"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    PersonaUsage = (await import("./persona-usage")).PersonaUsage
    await seed()
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("adds up cost and requests per persona from console chat sessions only", async () => {
    const report = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "persona" })
    expect(report.rows.map((row) => [row.personaName, row.costMicroCents, row.requestCount])).toEqual([
      ["reviewer", 170, 3],
      ["build", 30, 1],
    ])
    expect(report.total.costMicroCents).toBe(200)
    expect(report.unattributed.costMicroCents).toBe(1027)
    expect(report.unattributed.requestCount).toBe(4)
    expect(report.period.costMicroCents).toBe(1227)
    expect(report.truncated).toBe(false)
  })

  test("never attributes a session of another person, another tenant or another client", async () => {
    const report = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "persona" })
    const reviewer = report.rows.find((row) => row.personaName === "reviewer")
    expect(reviewer?.costMicroCents).toBe(170)
    expect(report.rows.some((row) => row.costMicroCents === 900)).toBe(false)
  })

  test("reports one persona per day and per user", async () => {
    const days = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "day", persona: "reviewer" })
    expect(days.rows.map((row) => [row.date, row.costMicroCents])).toEqual([
      ["2026-12-01", 100],
      ["2026-12-02", 70],
    ])
    const users = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "user", persona: "reviewer" })
    expect(users.rows.map((row) => [row.userId, row.costMicroCents])).toEqual([
      [ADA, 150],
      [BEN, 20],
    ])
    expect(users.total.costMicroCents).toBe(170)
  })

  test("keeps to the date range and the caller's departments", async () => {
    const november = await PersonaUsage.report(everyone, { from: "2026-11-01", to: "2026-11-30", groupBy: "persona" })
    expect(november.rows.map((row) => [row.personaName, row.costMicroCents])).toEqual([["reviewer", 500]])
    const ops = await PersonaUsage.report({ tenantId: TENANT, departmentIds: [OPS] }, { ...RANGE, groupBy: "persona" })
    expect(ops.rows.map((row) => [row.personaName, row.costMicroCents])).toEqual([["reviewer", 20]])
    expect(ops.unattributed.costMicroCents).toBe(9)
    const none = await PersonaUsage.report({ tenantId: TENANT, departmentIds: [] }, { ...RANGE, groupBy: "persona" })
    expect(none.rows).toEqual([])
    expect(none.total.costMicroCents).toBe(0)
  })

  test("sees nothing of another tenant (foreign-tenant negative control)", async () => {
    const report = await PersonaUsage.report({ tenantId: OTHER, departmentIds: null }, { ...RANGE, groupBy: "persona" })
    expect(report.rows.map((row) => [row.personaName, row.costMicroCents])).toEqual([["reviewer", 900]])
  })

  test("reads grouped rows alone, and treats a session id that is not a UUID as unattributed", async () => {
    const rows = await PersonaUsage.rows(everyone, { ...RANGE, groupBy: "user", persona: "reviewer" })
    expect(rows.rows.map((row) => row.userId)).toEqual([ADA, BEN])
    expect(rows.truncated).toBe(false)
    await insertEvent({ user: ADA, department: ENG, session: "not-a-uuid", source: "console_assistant", at: "2026-12-03T10:00:00Z", cost: 3 })
    const report = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "persona" })
    expect(report.unattributed.costMicroCents).toBe(1030)
  })

  test("summarises the last 30 days per persona for the persona list", async () => {
    const summary = await PersonaUsage.summaryByPersona(everyone, { from: "2026-12-01", to: "2026-12-30" })
    expect(summary).toEqual({
      reviewer: expect.objectContaining({ costMicroCents: 170, requestCount: 3 }),
      build: expect.objectContaining({ costMicroCents: 30, requestCount: 1 }),
    })
  })
})
