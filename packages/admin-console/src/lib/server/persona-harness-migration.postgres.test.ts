import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { randomBytes, randomUUID } from "node:crypto"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import { RetiredPersonaSeeds } from "#lib/server/retired-persona-seeds.test-fixture.ts"
import { PersonaHarnessBounds } from "#lib/server/persona-harness-bounds.test-fixture.ts"

const available = await scratchPostgresAvailable()
const MIGRATION = "0313_persona_harness"
const migrationsDir = join(import.meta.dir, "..", "..", "..", "migrations")
const PROBE_ROLE = `persona_rls_probe_${randomBytes(6).toString("hex")}`
const MIGRATOR_ROLE = `persona_migrator_${randomBytes(6).toString("hex")}`
const NOTE_PROBE_ROLE = `persona_note_probe_${randomBytes(6).toString("hex")}`
const DATA_CHUNK_MARKER = '"retired_persona_seed"'

let scratch: ScratchDatabase | undefined

async function statements(file: string): Promise<string[]> {
  const source = await readFile(file, "utf8")
  return source
    .split("--> statement-breakpoint")
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !part.startsWith('DELETE FROM "__migrations"'))
}

async function run(file: string): Promise<void> {
  for (const statement of await statements(file)) await scratch!.sql.unsafe(statement)
}

const forwardFile = join(migrationsDir, `${MIGRATION}.sql`)
const forward = () => run(forwardFile)
const rollbackFile = join(migrationsDir, "rollback", `${MIGRATION}.down.sql`)
const rollback = () => run(rollbackFile)

async function rollbackWithRestoreChunkAs(role: string): Promise<void> {
  const [restore, ...rest] = await statements(rollbackFile)
  await scratch!.sql.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE "${role}"`)
    await tx.unsafe(restore!)
  })
  for (const statement of rest) await scratch!.sql.unsafe(statement)
}

async function forwardWithDataChunkAs(role: string, beforeData: () => Promise<void>): Promise<void> {
  for (const statement of await statements(forwardFile)) {
    if (!statement.includes(DATA_CHUNK_MARKER)) {
      await scratch!.sql.unsafe(statement)
      continue
    }
    await beforeData()
    await scratch!.sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${role}"`)
      await tx.unsafe(statement)
    })
  }
}

async function refusal(query: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(query).then(
    () => null,
    (error: unknown) => error,
  )
}

type PersonaRow = { id: string; name: string; prompt: string; enabled: boolean; former_built_in?: boolean }

describe.skipIf(!available)(`${MIGRATION} migration`, () => {
  const untouchedTenant = randomUUID()
  const editedTenant = randomUUID()
  const otherTenant = randomUUID()
  const doomedTenant = randomUUID()
  const grantedPersona = randomUUID()
  const ids = new Map<string, string>()

  async function insertSeeds(tenantId: string, change: (seed: Record<string, unknown>) => Record<string, unknown>) {
    for (const seed of RetiredPersonaSeeds.seeds(tenantId)) {
      const row = change({
        ...seed,
        id: seed.name === "test-writer" && tenantId === editedTenant ? grantedPersona : randomUUID(),
      })
      ids.set(`${tenantId}:${String(row.name)}`, String(row.id))
      await scratch!.sql`
        INSERT INTO "agent_persona" (id, tenant_id, name, description, mode, prompt, color, hidden, permission, enabled)
        VALUES (${String(row.id)}, ${tenantId}, ${String(row.name)}, ${row.description as string}, ${String(row.mode)},
          ${String(row.prompt)}, ${row.color as string}, false, ${scratch!.sql.json(row.permission as never)}, ${Boolean(row.enabled)})
      `
    }
  }

  const switchOffDocumentation = (seed: Record<string, unknown>) =>
    seed.name === "documentation" ? { ...seed, enabled: false } : seed

  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("persona_harness"), (file) => !file.startsWith(MIGRATION))
    await scratch.migrate()
    const sql = scratch.sql
    for (const id of [untouchedTenant, editedTenant, otherTenant, doomedTenant]) {
      await sql`
        INSERT INTO "tenant" (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
        VALUES (${id}, 'Acme', ${`acme-${id}`}, ${id}, ${id}, 'sealed')
      `
    }
    await sql`UPDATE "tenant" SET disabled_native_agents = '["plan"]'::jsonb WHERE id = ${untouchedTenant}`
    await sql`
      UPDATE "tenant" SET default_persona_name = 'security-review', default_agents = '{"desktop": "orchestrator"}'::jsonb
      WHERE id = ${editedTenant}
    `
    await insertSeeds(untouchedTenant, switchOffDocumentation)
    await insertSeeds(doomedTenant, switchOffDocumentation)
    await insertSeeds(editedTenant, (seed) =>
      seed.name === "code-review" ? { ...seed, prompt: "Review with our house checklist." } : seed,
    )
    await sql`
      INSERT INTO "agent_persona" (id, tenant_id, name, mode, prompt, permission)
      VALUES (${randomUUID()}, ${otherTenant}, 'reviewer', 'subagent', 'Review.', '{}'::jsonb)
    `
    await sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL session_replication_role = replica")
      await tx`
        INSERT INTO "mcp_server_grant" (tenant_id, mcp_server_id, principal_type, principal_agent_persona_id, effect,
          pinned_catalogue_hash, pinned_catalogue_version)
        VALUES (${editedTenant}, ${randomUUID()}, 'agent_persona', ${grantedPersona}, 'allow', ${"a".repeat(64)}, 1)
      `
    })
    await forward()
  }, 180_000)

  afterAll(async () => {
    for (const role of [PROBE_ROLE, MIGRATOR_ROLE, NOTE_PROBE_ROLE]) {
      await scratch?.sql.unsafe(`DROP OWNED BY "${role}"`).catch(() => undefined)
      await scratch?.sql.unsafe(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined)
    }
    await scratch?.drop()
  })

  async function personas(tenantId: string): Promise<PersonaRow[]> {
    return scratch!.sql<PersonaRow[]>`
      SELECT id, name, prompt, enabled, former_built_in FROM "agent_persona" WHERE tenant_id = ${tenantId} ORDER BY name
    `
  }

  async function disabledNatives(tenantId: string): Promise<string[]> {
    const [row] = await scratch!.sql<{ names: string[] }[]>`
      SELECT disabled_native_agents AS names FROM "tenant" WHERE id = ${tenantId}
    `
    return [...(row?.names ?? [])].sort()
  }

  it("removes every untouched former seed and keeps a switched-off one switched off", async () => {
    expect(await personas(untouchedTenant)).toEqual([])
    expect(await disabledNatives(untouchedTenant)).toEqual(["documentation", "plan"])
    const notes = await scratch!.sql<{ step: string; switched_off: boolean; name: string; stored: string | null }[]>`
      SELECT step, switched_off, name, persona ->> 'name' AS stored FROM "persona_retirement_note"
      WHERE tenant_id = ${untouchedTenant} ORDER BY name
    `
    expect(notes).toEqual([
      { step: "removed", switched_off: false, name: "code-review", stored: "code-review" },
      { step: "removed", switched_off: true, name: "documentation", stored: "documentation" },
      { step: "removed", switched_off: false, name: "orchestrator", stored: "orchestrator" },
      { step: "removed", switched_off: false, name: "security-review", stored: "security-review" },
      { step: "removed", switched_off: false, name: "test-writer", stored: "test-writer" },
    ])
  })

  it("keeps an edited, pinned or MCP-granted former seed as a flagged custom persona", async () => {
    const kept = await personas(editedTenant)
    expect(kept.map((row) => [row.name, row.former_built_in])).toEqual([
      ["code-review", true],
      ["orchestrator", true],
      ["security-review", true],
      ["test-writer", true],
    ])
    expect(kept.find((row) => row.name === "code-review")?.prompt).toBe("Review with our house checklist.")
    expect(await disabledNatives(editedTenant)).toEqual([])
  })

  it("records a kept persona by id and name only, never its admin-edited content", async () => {
    const notes = await scratch!.sql<{ persona_id: string; name: string; stored: boolean }[]>`
      SELECT persona_id, name, persona IS NOT NULL AS stored FROM "persona_retirement_note"
      WHERE tenant_id = ${editedTenant} AND step = 'kept' ORDER BY name
    `
    expect(notes).toEqual(
      ["code-review", "orchestrator", "security-review", "test-writer"].map((name) => ({
        persona_id: ids.get(`${editedTenant}:${name}`)!,
        name,
        stored: false,
      })),
    )
    const refused = await refusal(scratch!.sql`
      INSERT INTO "persona_retirement_note" (tenant_id, persona_id, name, step, persona)
      VALUES (${editedTenant}, ${randomUUID()}, 'code-review', 'kept', '{"prompt": "secret"}'::jsonb)
    `)
    expect(refused).not.toBeNull()
  })

  it("leaves other personas and other tenants alone", async () => {
    expect((await personas(otherTenant)).map((row) => [row.name, row.former_built_in])).toEqual([["reviewer", false]])
  })

  it("isolates persona availability by tenant under row level security", async () => {
    const sql = scratch!.sql
    await sql.unsafe(`CREATE ROLE "${PROBE_ROLE}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT SELECT, INSERT ON "persona_availability" TO "${PROBE_ROLE}"`)
    await sql`
      INSERT INTO "persona_availability" (tenant_id, persona_name, apps, role_ids)
      VALUES (${editedTenant}, 'code-review', ARRAY['tui']::varchar(16)[], ARRAY[${randomUUID()}]::uuid[])
    `
    const seen = await sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${PROBE_ROLE}"`)
      await tx`SELECT set_config('app.tenant_id', ${otherTenant}, true)`
      return tx<{ persona_name: string }[]>`SELECT persona_name FROM "persona_availability"`
    })
    expect(seen).toEqual([])
    const refused = await refusal(
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${PROBE_ROLE}"`)
        await tx`SELECT set_config('app.tenant_id', ${otherTenant}, true)`
        await tx`INSERT INTO "persona_availability" (tenant_id, persona_name) VALUES (${editedTenant}, 'build')`
      }),
    )
    expect(refused).not.toBeNull()
    const own = await sql.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE "${PROBE_ROLE}"`)
      await tx`SELECT set_config('app.tenant_id', ${editedTenant}, true)`
      return tx<{ persona_name: string }[]>`SELECT persona_name FROM "persona_availability"`
    })
    expect(own).toEqual([{ persona_name: "code-review" }])
  })

  it("isolates retirement notes by tenant under row level security", async () => {
    const sql = scratch!.sql
    await sql.unsafe(`CREATE ROLE "${NOTE_PROBE_ROLE}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT SELECT, INSERT ON "persona_retirement_note" TO "${NOTE_PROBE_ROLE}"`)
    await sql.unsafe(`GRANT USAGE ON SEQUENCE "persona_retirement_note_id_seq" TO "${NOTE_PROBE_ROLE}"`)
    const [policy] = await sql<{ enabled: boolean; forced: boolean }[]>`
      SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced FROM pg_class
      WHERE oid = 'public.persona_retirement_note'::regclass
    `
    expect(policy).toEqual({ enabled: true, forced: true })
    const visibleTo = (tenantId: string) =>
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${NOTE_PROBE_ROLE}"`)
        await tx`SELECT set_config('app.tenant_id', ${tenantId}, true)`
        return tx<{ tenant_id: string }[]>`SELECT DISTINCT tenant_id FROM "persona_retirement_note"`
      })
    expect(await visibleTo(untouchedTenant)).toEqual([{ tenant_id: untouchedTenant }])
    expect(await visibleTo(editedTenant)).toEqual([{ tenant_id: editedTenant }])
    expect(await visibleTo(otherTenant)).toEqual([])
    const refused = await refusal(
      sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE "${NOTE_PROBE_ROLE}"`)
        await tx`SELECT set_config('app.tenant_id', ${otherTenant}, true)`
        await tx`
          INSERT INTO "persona_retirement_note" (tenant_id, persona_id, name, step)
          VALUES (${editedTenant}, ${randomUUID()}, 'code-review', 'kept')
        `
      }),
    )
    expect(refused).not.toBeNull()
  })

  it("refuses an unknown app and a malformed persona name", async () => {
    const sql = scratch!.sql
    const refusedApp = await refusal(sql`
      INSERT INTO "persona_availability" (tenant_id, persona_name, apps)
      VALUES (${otherTenant}, 'reviewer', ARRAY['browser']::varchar(16)[])
    `)
    expect(refusedApp).not.toBeNull()
    const refusedName = await refusal(sql`
      INSERT INTO "persona_availability" (tenant_id, persona_name) VALUES (${otherTenant}, 'Not A Name')
    `)
    expect(refusedName).not.toBeNull()
  })

  it("refuses a NULL element in any availability list", async () => {
    const sql = scratch!.sql
    const outcomes = []
    for (const column of ["apps", "user_ids", "role_ids", "department_ids"]) {
      const cast = column === "apps" ? "varchar(16)[]" : "uuid[]"
      const refused = await refusal(
        sql.unsafe(
          `INSERT INTO "persona_availability" (tenant_id, persona_name, "${column}") VALUES ($1, 'reviewer', ARRAY[NULL]::${cast})`,
          [otherTenant],
        ),
      )
      outcomes.push({ column, refused: refused !== null })
    }
    expect(outcomes).toEqual(
      ["apps", "user_ids", "role_ids", "department_ids"].map((column) => ({ column, refused: true })),
    )
  })

  it("stores the largest harness and improvement policy the schemas allow and refuses anything larger", async () => {
    const sql = scratch!.sql
    const personaId = randomUUID()
    await sql`
      INSERT INTO "agent_persona" (id, tenant_id, name, mode, prompt, permission, harness)
      VALUES (${personaId}, ${otherTenant}, 'bounded', 'subagent', 'Bounded.', '{}'::jsonb,
        ${sql.json(PersonaHarnessBounds.largestHarness() as never)})
    `
    await sql`
      UPDATE "tenant" SET improvement_policy = ${sql.json(PersonaHarnessBounds.largestImprovementPolicy() as never)}
      WHERE id = ${otherTenant}
    `
    const oversizedHarness = await refusal(sql`
      UPDATE "agent_persona"
      SET harness = ${sql.json(PersonaHarnessBounds.oversized(PersonaHarnessBounds.HARNESS_MAX_BYTES))}
      WHERE id = ${personaId}
    `)
    expect(oversizedHarness).not.toBeNull()
    const oversizedPolicy = await refusal(sql`
      UPDATE "tenant"
      SET improvement_policy = ${sql.json(PersonaHarnessBounds.oversized(PersonaHarnessBounds.IMPROVEMENT_POLICY_MAX_BYTES))}
      WHERE id = ${otherTenant}
    `)
    expect(oversizedPolicy).not.toBeNull()
    await sql`DELETE FROM "agent_persona" WHERE id = ${personaId}`
    await sql`UPDATE "tenant" SET improvement_policy = NULL WHERE id = ${otherTenant}`
  })

  it("leaves every new check on tenant and agent_persona validated", async () => {
    const rows = await scratch!.sql<{ name: string; validated: boolean }[]>`
      SELECT conname AS name, convalidated AS validated FROM pg_constraint
      WHERE conrelid IN ('public.tenant'::regclass, 'public.agent_persona'::regclass)
        AND conname IN (
          'agent_persona_harness_object_check', 'agent_persona_harness_size_check',
          'tenant_improvement_policy_object_check', 'tenant_improvement_policy_size_check'
        )
      ORDER BY conname
    `
    expect(rows).toEqual([
      { name: "agent_persona_harness_object_check", validated: true },
      { name: "agent_persona_harness_size_check", validated: true },
      { name: "tenant_improvement_policy_object_check", validated: true },
      { name: "tenant_improvement_policy_size_check", validated: true },
    ])
  })

  it("rolls back by restoring the removed personas and the switches, and applies again cleanly", async () => {
    await scratch!.sql`DELETE FROM "tenant" WHERE id = ${doomedTenant}`
    await scratch!.sql`
      UPDATE "tenant" SET disabled_native_agents = '["plan", "documentation", "code-review"]'::jsonb
      WHERE id = ${untouchedTenant}
    `
    await rollback()
    const restored = await scratch!.sql<PersonaRow[]>`
      SELECT id, name, prompt, enabled FROM "agent_persona" WHERE tenant_id = ${untouchedTenant} ORDER BY name
    `
    expect(restored.map((row) => [row.name, row.enabled])).toEqual([
      ["code-review", true],
      ["documentation", false],
      ["orchestrator", true],
      ["security-review", true],
      ["test-writer", true],
    ])
    expect(restored.every((row) => row.id === ids.get(`${untouchedTenant}:${row.name}`))).toBe(true)
    expect(await disabledNatives(untouchedTenant)).toEqual(["code-review", "plan"])
    const [doomed] = await scratch!.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM "agent_persona" WHERE tenant_id = ${doomedTenant}
    `
    expect(doomed?.count).toBe(0)
    const [columns] = await scratch!.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM information_schema.columns
      WHERE table_name = 'agent_persona' AND column_name IN ('harness', 'former_built_in')
    `
    expect(columns?.count).toBe(0)
    const [tables] = await scratch!.sql<{ availability: string | null; notes: string | null }[]>`
      SELECT to_regclass('public.persona_availability')::text AS availability,
        to_regclass('public.persona_retirement_note')::text AS notes
    `
    expect(tables).toEqual({ availability: null, notes: null })
    await forward()
    expect(await personas(untouchedTenant)).toEqual([])
    expect(await disabledNatives(untouchedTenant)).toEqual(["code-review", "documentation", "plan"])
    expect((await personas(editedTenant)).every((row) => row.former_built_in)).toBe(true)
  })

  it("sees every MCP grant when the migrating role is held to row level security", async () => {
    const sql = scratch!.sql
    await rollback()
    await sql.unsafe(`CREATE ROLE "${MIGRATOR_ROLE}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
    await sql.unsafe(`GRANT SELECT, UPDATE, DELETE ON "agent_persona" TO "${MIGRATOR_ROLE}"`)
    await sql.unsafe(`GRANT SELECT, UPDATE ON "tenant" TO "${MIGRATOR_ROLE}"`)
    await sql.unsafe(`GRANT SELECT ON "mcp_server_grant", "mcp_tool_grant" TO "${MIGRATOR_ROLE}"`)
    await forwardWithDataChunkAs(MIGRATOR_ROLE, async () => {
      await sql.unsafe(`GRANT INSERT ON "persona_retirement_note" TO "${MIGRATOR_ROLE}"`)
      await sql.unsafe(`GRANT USAGE ON SEQUENCE "persona_retirement_note_id_seq" TO "${MIGRATOR_ROLE}"`)
    })
    expect((await personas(editedTenant)).map((row) => [row.name, row.former_built_in])).toEqual([
      ["code-review", true],
      ["orchestrator", true],
      ["security-review", true],
      ["test-writer", true],
    ])
    expect(await personas(untouchedTenant)).toEqual([])
  })

  it("restores the removed personas when the rolling-back role is held to row level security", async () => {
    const sql = scratch!.sql
    await sql.unsafe(`GRANT SELECT, INSERT ON "agent_persona" TO "${MIGRATOR_ROLE}"`)
    await sql.unsafe(`GRANT SELECT ON "persona_retirement_note" TO "${MIGRATOR_ROLE}"`)
    await rollbackWithRestoreChunkAs(MIGRATOR_ROLE)
    const restored = await sql<{ name: string }[]>`
      SELECT name FROM "agent_persona" WHERE tenant_id = ${untouchedTenant} ORDER BY name
    `
    expect(restored.map((row) => row.name)).toEqual([
      "code-review",
      "documentation",
      "orchestrator",
      "security-review",
      "test-writer",
    ])
    await forward()
  })
})
