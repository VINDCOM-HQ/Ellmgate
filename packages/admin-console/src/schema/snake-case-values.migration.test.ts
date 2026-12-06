import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../..")
const migrationsDir = join(repoRoot, "packages/admin-console/migrations")

const read = (name: string) => readFileSync(join(migrationsDir, name), "utf8")

function numbers(): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .map((name) => name.slice(0, 4))
}

describe("0262 the session approval permission action is snake_case", () => {
  const name = "0262_permission_action_snake_case"

  it("ships the migration and its rollback under its own number", () => {
    expect(existsSync(join(migrationsDir, `${name}.sql`))).toBe(true)
    expect(existsSync(join(migrationsDir, `rollback/${name}.down.sql`))).toBe(true)
    expect(numbers().filter((number) => number === "0262")).toEqual(["0262"])
  })

  it("rewrites policy rules, persona permissions and tool permissions, and the rollback reverses each", () => {
    const up = read(`${name}.sql`)
    const down = read(`rollback/${name}.down.sql`)
    for (const table of ['UPDATE "policy"', 'UPDATE "agent_persona"', 'UPDATE "tool_permission"']) {
      expect(up).toContain(table)
      expect(down).toContain(table)
    }
    expect(up).toContain(`WHERE "action" = 'askAllowSession'`)
    expect(up).toContain(`to_jsonb('ask_allow_session'::text)`)
    expect(down).toContain(`WHERE "action" = 'ask_allow_session'`)
    expect(down).toContain(`to_jsonb('askAllowSession'::text)`)
  })
})

describe("0263 the provider auth type is snake_case", () => {
  const name = "0263_provider_auth_type_snake_case"

  it("ships the migration and its rollback under its own number", () => {
    expect(existsSync(join(migrationsDir, `${name}.sql`))).toBe(true)
    expect(existsSync(join(migrationsDir, `rollback/${name}.down.sql`))).toBe(true)
    expect(numbers().filter((number) => number === "0263")).toEqual(["0263"])
  })

  it("rewrites the stored authType and the rollback restores it", () => {
    expect(read(`${name}.sql`)).toContain(`"provider_config" ->> 'authType' = 'api-key'`)
    expect(read(`${name}.sql`)).toContain(`to_jsonb('api_key'::text)`)
    expect(read(`rollback/${name}.down.sql`)).toContain(`"provider_config" ->> 'authType' = 'api_key'`)
    expect(read(`rollback/${name}.down.sql`)).toContain(`to_jsonb('api-key'::text)`)
  })
})
