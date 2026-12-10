import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { legacyControlRules } from "#lib/policy-controls/legacy-expansion.ts"

const migrationsDir = join(import.meta.dir, "../../migrations")
const name = "0297_policy_controls"
const up = readFileSync(join(migrationsDir, `${name}.sql`), "utf8")
const down = readFileSync(join(migrationsDir, `rollback/${name}.down.sql`), "utf8")

const jsonLiteral = (value: unknown) => `'${JSON.stringify(value)}'::jsonb`

describe("0297 policy controls migration", () => {
  it("ships the migration and its rollback under its own number", () => {
    expect(existsSync(join(migrationsDir, `${name}.sql`))).toBe(true)
    const numbers = readdirSync(migrationsDir)
      .filter((file) => file.endsWith(".sql"))
      .map((file) => file.slice(0, 4))
    expect(numbers.filter((number) => number === "0297")).toEqual(["0297"])
  })

  it("replaces every current preset expansion with a control at the contract's version", () => {
    const presetControl: Record<string, string> = { sandbox: "maximum_restriction", require_approval: "approve_edits" }
    const presets = [
      ...PolicyCapabilities.PRESETS.map((preset) => ({ ...preset, action: "deny" as const })),
      ...PolicyCapabilities.EDIT_PRESETS,
    ]
    for (const preset of presets) {
      const controlId = presetControl[preset.id] ?? preset.id
      const control = PolicyCapabilities.controlOf(controlId)
      expect(control).toBeDefined()
      expect(up).toContain(jsonLiteral(PolicyCapabilities.capabilityRules(preset.capabilities, preset.action)))
      expect(up).toContain(jsonLiteral({ id: controlId, version: control?.version, params: {} }))
    }
  })

  it("tries the largest preset first so a partial match is left as custom rules", () => {
    const sizes = [...up.matchAll(/\((\d), '(\[[^']*\])'::jsonb, '\{"id"/g)].map((match) => ({
      position: Number(match[1]),
      size: (JSON.parse(match[2] ?? "[]") as unknown[]).length,
    }))
    expect(sizes.length).toBe(6)
    const ordered = [...sizes].sort((a, b) => a.position - b.position).map((entry) => entry.size)
    expect(ordered).toEqual([...ordered].sort((a, b) => b - a))
  })

  it("turns every sensitive file group into the protect control's group parameter", () => {
    expect(PolicyCapabilities.controlOf("protect_sensitive_files")?.params).toEqual(["groups"])
    for (const file of PolicyCapabilities.SENSITIVE_FILES) {
      expect(up).toContain(`'${file.id}', '${file.pathPattern}'`)
      expect(down).toContain(`('${file.id}', '${file.pathPattern}')`)
    }
  })

  it("rolls every control in the contract back to the rules engines before controls receive", () => {
    for (const control of PolicyCapabilities.CONTROLS.filter((entry) => entry.kind !== "path_deny")) {
      expect(down).toContain(`('${control.id}', ${jsonLiteral(legacyControlRules({ id: control.id }))})`)
    }
  })

  it("drops the new storage and forgets the migration on rollback", () => {
    expect(down).toContain(`DROP TABLE IF EXISTS "policy_block_settings"`)
    expect(down).toContain(`DROP COLUMN IF EXISTS "controls"`)
    expect(down).toContain(`DROP COLUMN IF EXISTS "on_block"`)
    expect(down).toContain(`DELETE FROM "__migrations" WHERE "name" = '${name}'`)
  })

  it("starts every tenant on ending the turn with the contract's limits", () => {
    expect(up).toContain(`"default_mode" varchar(16) NOT NULL DEFAULT '${PolicyCapabilities.POLICY_BLOCK.default}'`)
    expect(up).toContain(`"per_turn_limit" integer NOT NULL DEFAULT ${PolicyCapabilities.POLICY_BLOCK.perTurnLimit.default}`)
    expect(up).toContain(
      `"per_session_limit" integer NOT NULL DEFAULT ${PolicyCapabilities.POLICY_BLOCK.perSessionLimit.default}`,
    )
  })
})
