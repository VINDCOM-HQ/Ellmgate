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
if (!available) console.warn("[persona trigger results postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const TENANT = randomUUID()
const OTHER = randomUUID()
const ACTOR = randomUUID()

const HARNESS = {
  version: 1,
  triggers: [
    { event: "before_finish" as const, action: { kind: "run_script" as const, script: "lint" } },
    { event: "subagent_finished" as const, action: { kind: "delegate_check" as const, persona: "code-review", prompt: "Check" } },
    { event: "file_changed" as const, action: { kind: "remind" as const, text: "Run the tests" } },
  ],
}

let scratch: ScratchDatabase | undefined
let PersonaTriggerResults: typeof import("./persona-trigger-results").PersonaTriggerResults

async function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

type Row = {
  readonly tenant?: string
  readonly action: string
  readonly subject: string
  readonly outcome?: string
  readonly at: string
  readonly resource?: string
  readonly email?: string | null
}

async function insertAudit(row: Row): Promise<void> {
  const eventDetails = {
    sessionId: "ses_one",
    toolName: row.subject,
    ...(row.outcome ? { class: row.outcome } : {}),
  }
  await (await sql())`
    INSERT INTO audit_trail (tenant_id, actor_id, actor_email, action, resource, details, created_at)
    VALUES (${row.tenant ?? TENANT}, ${ACTOR}, ${row.email === undefined ? "dev@example.test" : row.email},
      ${row.action}, ${row.resource ?? "agent_pep"}, ${(await sql()).json({ eventDetails })}, ${row.at})
  `
}

async function seed(): Promise<void> {
  const db = await sql()
  for (const id of [TENANT, OTHER]) {
    await db`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${id}, ${`Triggers ${id}`}, ${`triggers-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    `
  }
  await insertAudit({ action: "agent.tool_call.trigger_fired", subject: "before_finish:run_script:lint", outcome: "failed", at: "2026-12-18T09:00:00Z" })
  await insertAudit({ action: "agent.tool_call.trigger_refused", subject: "before_finish:run_script:lint", outcome: "digest_mismatch", at: "2026-12-18T10:00:00Z" })
  await insertAudit({ action: "agent.tool_call.trigger_fired", subject: "subagent_finished:delegate_check:code-review", outcome: "delegated", at: "2026-12-18T08:00:00Z" })
  await insertAudit({ action: "agent.tool_call.trigger_refused", subject: "file_changed:remind:reminder", at: "2026-12-18T07:00:00Z", email: null })
  await insertAudit({ action: "agent.tool_call.trigger_fired", subject: "before_finish:run_script:other", outcome: "passed", at: "2026-12-18T11:00:00Z" })
  await insertAudit({ action: "agent.tool_call.denied", subject: "before_finish:run_script:lint", at: "2026-12-18T11:30:00Z" })
  await insertAudit({ action: "agent.tool_call.trigger_fired", subject: "before_finish:run_script:lint", outcome: "passed", at: "2026-12-18T12:00:00Z", resource: "settings" })
  await insertAudit({ tenant: OTHER, action: "agent.tool_call.trigger_fired", subject: "before_finish:run_script:lint", outcome: "passed", at: "2026-12-18T12:30:00Z" })
}

describe.skipIf(!available)("PersonaTriggerResults.forHarness (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("persona_triggers"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    PersonaTriggerResults = (await import("./persona-trigger-results")).PersonaTriggerResults
    await seed()
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("lists the device trigger records that match this harness's triggers, newest first", async () => {
    const results = await PersonaTriggerResults.forHarness(TENANT, HARNESS)
    expect(results.map((result) => [result.outcome, result.subject.event, result.subject.action, result.subject.name, result.code])).toEqual([
      ["refused", "before_finish", "run_script", "lint", "digest_mismatch"],
      ["fired", "before_finish", "run_script", "lint", "failed"],
      ["fired", "subagent_finished", "delegate_check", "code-review", "delegated"],
      ["refused", "file_changed", "remind", "reminder", null],
    ])
    expect(results[0]?.actor).toBe("dev@example.test")
    expect(results[3]?.actor).toBe(`${ACTOR.slice(0, 8)}...`)
    expect(results[0]?.at).toBe("2026-12-18T10:00:00.000Z")
  })

  test("sees nothing of another tenant and nothing for a harness without triggers", async () => {
    const foreign = await PersonaTriggerResults.forHarness(OTHER, HARNESS)
    expect(foreign).toHaveLength(1)
    expect(await PersonaTriggerResults.forHarness(TENANT, { version: 1 })).toEqual([])
    expect(await PersonaTriggerResults.forHarness(TENANT, null)).toEqual([])
  })

  test("returns at most the limit", async () => {
    expect(await PersonaTriggerResults.forHarness(TENANT, HARNESS, 2)).toHaveLength(2)
  })
})
