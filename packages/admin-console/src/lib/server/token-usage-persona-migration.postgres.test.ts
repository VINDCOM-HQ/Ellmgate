import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { parseMigrationStatements } from "../../../scripts/run-migrations"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "./scratch-postgres.test-fixture"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[token usage persona migration] skipped: needs a local throwaway Postgres test DATABASE_URL")

const MIGRATION = "0314_token_usage_persona"
const migrationsDir = join(import.meta.dir, "..", "..", "..", "migrations")
const TENANT = randomUUID()
const USER = randomUUID()

let scratch: ScratchDatabase | undefined

async function applyFile(path: string): Promise<void> {
  for (const statement of parseMigrationStatements(readFileSync(path, "utf8"))) await scratch!.sql.unsafe(statement)
}

const forward = () => applyFile(join(migrationsDir, `${MIGRATION}.sql`))
const rollback = () => applyFile(join(migrationsDir, "rollback", `${MIGRATION}.down.sql`))

async function insertEvent(persona: string | null): Promise<void> {
  await scratch!.sql`
    INSERT INTO token_usage_event (tenant_id, user_id, usage_source, persona_name, model, provider, event_time)
    VALUES (${TENANT}, ${USER}, 'tui', ${persona}, 'model-a', 'provider-a', now())
  `
}

async function insertEventWithoutPersona(): Promise<void> {
  await scratch!.sql`
    INSERT INTO token_usage_event (tenant_id, user_id, usage_source, model, provider, event_time)
    VALUES (${TENANT}, ${USER}, 'tui', 'model-a', 'provider-a', now())
  `
}

async function refusal(query: PromiseLike<unknown>): Promise<string | undefined> {
  return Promise.resolve(query).then(
    () => undefined,
    (error: unknown) => (error as { constraint_name?: string }).constraint_name,
  )
}

async function personaColumn(): Promise<{ data_type: string; character_maximum_length: number; is_nullable: string } | undefined> {
  const [column] = await scratch!.sql<{ data_type: string; character_maximum_length: number; is_nullable: string }[]>`
    SELECT data_type, character_maximum_length, is_nullable FROM information_schema.columns
    WHERE table_name = 'token_usage_event' AND column_name = 'persona_name'
  `
  return column
}

async function personaCheck(): Promise<{ convalidated: boolean } | undefined> {
  const [check] = await scratch!.sql<{ convalidated: boolean }[]>`
    SELECT convalidated FROM pg_constraint WHERE conname = 'token_usage_event_persona_name_check'
  `
  return check
}

describe.skipIf(!available)(`${MIGRATION} migration`, () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("token_usage_persona"), () => true)
    await scratch.migrate()
    await scratch.sql`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${TENANT}, 'Persona usage', ${`persona-usage-${TENANT}`}, ${TENANT}, ${TENANT}, ${await testAuditSigningKeyEnc()})
    `
    await scratch.sql`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name, enabled)
      VALUES (${USER}, ${TENANT}, ${USER}, ${USER}, ${`${USER}@example.test`}, 'Ada', true)
    `
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("adds a nullable persona name with a validated check that follows the persona name rules", async () => {
    expect(await personaColumn()).toEqual({ data_type: "character varying", character_maximum_length: 128, is_nullable: "YES" })
    expect(await personaCheck()).toEqual({ convalidated: true })
    await insertEvent("code-review")
    await insertEvent(null)
    for (const invalid of ["Code-Review", "-x", "build agent", ""]) {
      expect(await refusal(insertEvent(invalid))).toBe("token_usage_event_persona_name_check")
    }
  })

  test("rolls back to the table without the column, keeping every usage row, and applies again", async () => {
    const [{ before }] = await scratch!.sql<{ before: number }[]>`SELECT count(*)::int AS before FROM token_usage_event`
    await rollback()
    expect(await personaColumn()).toBeUndefined()
    expect(await personaCheck()).toBeUndefined()
    await insertEventWithoutPersona()
    const [{ after }] = await scratch!.sql<{ after: number }[]>`SELECT count(*)::int AS after FROM token_usage_event`
    expect(after).toBe(before + 1)
    await forward()
    await forward()
    expect(await personaCheck()).toEqual({ convalidated: true })
    const [{ unnamed }] = await scratch!.sql<{ unnamed: number }[]>`
      SELECT count(*)::int AS unnamed FROM token_usage_event WHERE persona_name IS NULL
    `
    expect(unnamed).toBe(after)
  })
})
