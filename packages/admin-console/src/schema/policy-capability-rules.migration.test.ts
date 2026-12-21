import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"

const migrationsDir = join((import.meta as ImportMeta & { dir: string }).dir, "../../migrations")
const name = "0290_capability_policy_rules"
const up = () => readFileSync(join(migrationsDir, `${name}.sql`), "utf8")
const down = () => readFileSync(join(migrationsDir, `rollback/${name}.down.sql`), "utf8")

const INTRODUCED_AFTER_0290 = ["persistence_write", "root_delete", "credential_store_write"]

const LEGACY_CATEGORIES = PolicyCapabilities.CAPABILITIES.map((capability) => capability.id).filter(
  (id) => id !== "file_write" && !INTRODUCED_AFTER_0290.includes(id),
)

describe("0290 policy presets and checkboxes become shell-agnostic capabilities", () => {
  it("ships the migration and its rollback under its own number", () => {
    expect(existsSync(join(migrationsDir, `${name}.sql`))).toBe(true)
    expect(existsSync(join(migrationsDir, `rollback/${name}.down.sql`))).toBe(true)
    const numbers = readdirSync(migrationsDir)
      .filter((file) => file.endsWith(".sql"))
      .map((file) => file.slice(0, 4))
    expect(numbers.filter((number) => number === "0290")).toEqual(["0290"])
  })

  it("renames every legacy bash category rule and the rollback renames it back", () => {
    for (const id of LEGACY_CATEGORIES) {
      expect(up()).toContain(`'bash:${id}'`)
      expect(down()).toContain(`'capability:${id}'`)
    }
    expect(up()).not.toContain("'bash:file_write'")
  })

  it("only rewrites a seeded policy whose rules nobody changed", () => {
    expect(up()).toContain(`WHERE "name" = 'Block destructive commands'`)
    expect(up()).toContain(`WHERE "name" = 'Protect environment files'`)
    expect(up().match(/AND "rules" = '/g)?.length).toBe(2)
  })

  it("leaves what a stored policy allows unchanged apart from the rename", () => {
    expect(up()).not.toContain("capability:file_write")
    expect(up().match(/^UPDATE /gm)?.length).toBe(3)
  })

  it("forgets the migration on rollback", () => {
    expect(down()).toContain(`DELETE FROM "__migrations" WHERE "name" = '${name}'`)
  })
})
