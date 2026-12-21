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
if (!available) console.warn("[persona usage recorded postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const TENANT = randomUUID()
const OTHER = randomUUID()
const ADA = randomUUID()
const BEN = randomUUID()
const FOREIGN_USER = randomUUID()
const ADA_CHAT = randomUUID()
const ADA_RELABELLED_CHAT = randomUUID()

let scratch: ScratchDatabase | undefined
let PersonaUsage: typeof import("./persona-usage").PersonaUsage

type Event = {
  readonly tenant?: string
  readonly user: string
  readonly session: string | null
  readonly source: string | null
  readonly persona: string | null
  readonly at: string
  readonly cost: number
}

async function insertEvent(event: Event): Promise<void> {
  if (!scratch) throw new Error("scratch database missing")
  await scratch.sql`
    INSERT INTO token_usage_event (tenant_id, user_id, session_id, usage_source, persona_name, model, provider,
      input_tokens, output_tokens, cost_micro_cents, event_time)
    VALUES (${event.tenant ?? TENANT}, ${event.user}, ${event.session}, ${event.source}, ${event.persona},
      'model-a', 'provider-a', 100, 10, ${event.cost}, ${event.at})
  `
}

async function seed(): Promise<void> {
  if (!scratch) throw new Error("scratch database missing")
  const db = scratch.sql
  for (const id of [TENANT, OTHER]) {
    await db`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${id}, ${`Recorded ${id}`}, ${`recorded-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    `
  }
  for (const [id, tenant] of [[ADA, TENANT], [BEN, TENANT], [FOREIGN_USER, OTHER]] as const) {
    await db`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name, enabled)
      VALUES (${id}, ${tenant}, ${id}, ${id}, ${`${id}@example.test`}, ${id}, true)
    `
  }
  await db`INSERT INTO chat_session (id, tenant_id, user_id, persona) VALUES (${ADA_CHAT}, ${TENANT}, ${ADA}, 'reviewer')`
  await db`INSERT INTO chat_session (id, tenant_id, user_id, persona) VALUES (${ADA_RELABELLED_CHAT}, ${TENANT}, ${ADA}, 'reviewer')`
  await insertEvent({ user: ADA, session: randomUUID(), source: "tui", persona: "build", at: "2026-12-02T10:00:00Z", cost: 400 })
  await insertEvent({ user: BEN, session: randomUUID(), source: "desktop", persona: "build", at: "2026-12-03T10:00:00Z", cost: 200 })
  await insertEvent({ user: BEN, session: "vscode-session", source: "vscode", persona: "code-review", at: "2026-12-03T11:00:00Z", cost: 80 })
  await insertEvent({ user: ADA, session: ADA_CHAT, source: "console_assistant", persona: null, at: "2026-12-04T10:00:00Z", cost: 60 })
  await insertEvent({ user: ADA, session: ADA_RELABELLED_CHAT, source: "admin_chat", persona: "code-review", at: "2026-12-04T11:00:00Z", cost: 20 })
  await insertEvent({ user: ADA, session: randomUUID(), source: "tui", persona: null, at: "2026-12-05T10:00:00Z", cost: 1000 })
  await insertEvent({ tenant: OTHER, user: FOREIGN_USER, session: randomUUID(), source: "tui", persona: "build", at: "2026-12-02T10:00:00Z", cost: 900 })
}

const RANGE = { from: "2026-12-01", to: "2026-12-31" }
const everyone = { tenantId: TENANT, departmentIds: null }

describe.skipIf(!available)("PersonaUsage with the persona recorded on the usage event (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("persona_usage_recorded"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    PersonaUsage = (await import("./persona-usage")).PersonaUsage
    await seed()
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("attributes Desktop, TUI and VS Code usage to the persona the gateway recorded", async () => {
    const report = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "persona" })
    expect(report.rows.map((row) => [row.personaName, row.costMicroCents, row.requestCount])).toEqual([
      ["build", 600, 2],
      ["code-review", 100, 2],
      ["reviewer", 60, 1],
    ])
    expect(report.total.costMicroCents).toBe(760)
    expect(report.unattributed.costMicroCents).toBe(1000)
    expect(report.unattributed.requestCount).toBe(1)
    expect(report.period.costMicroCents).toBe(1760)
  })

  test("prefers the recorded persona and falls back to the console session only for an event without one", async () => {
    const reviewer = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "day", persona: "reviewer" })
    expect(reviewer.rows.map((row) => [row.date, row.costMicroCents])).toEqual([["2026-12-04", 60]])
    const codeReview = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "user", persona: "code-review" })
    expect(codeReview.rows.map((row) => [row.userId, row.costMicroCents])).toEqual([
      [BEN, 80],
      [ADA, 20],
    ])
  })

  test("reports a recorded persona per person and per day", async () => {
    const users = await PersonaUsage.report(everyone, { ...RANGE, groupBy: "user", persona: "build" })
    expect(users.rows.map((row) => [row.userId, row.costMicroCents])).toEqual([
      [ADA, 400],
      [BEN, 200],
    ])
    const days = await PersonaUsage.rows(everyone, { ...RANGE, groupBy: "day", persona: "build" })
    expect(days.rows.map((row) => [row.date, row.costMicroCents])).toEqual([
      ["2026-12-02", 400],
      ["2026-12-03", 200],
    ])
  })

  test("never counts another tenant's recorded persona (foreign-tenant negative control)", async () => {
    const ours = await PersonaUsage.summaryByPersona(everyone, RANGE)
    expect(ours.build?.costMicroCents).toBe(600)
    const theirs = await PersonaUsage.report({ tenantId: OTHER, departmentIds: null }, { ...RANGE, groupBy: "persona" })
    expect(theirs.rows.map((row) => [row.personaName, row.costMicroCents])).toEqual([["build", 900]])
    expect(theirs.unattributed.costMicroCents).toBe(0)
  })
})
