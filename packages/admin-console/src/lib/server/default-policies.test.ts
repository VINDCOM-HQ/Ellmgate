import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { Policy } from "@vindcom/platform-core/schemas/policy"
import { DEFAULT_POLICIES, defaultPolicyRows } from "./default-policies"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import { legacyControlRules } from "#lib/policy-controls/legacy-expansion.ts"

const migrationsDir = join((import.meta as ImportMeta & { dir: string }).dir, "../../../migrations")
const migration = readFileSync(join(migrationsDir, "0290_capability_policy_rules.sql"), "utf8")
const controlsMigration = readFileSync(join(migrationsDir, "0297_policy_controls.sql"), "utf8")
const controlsRollback = readFileSync(join(migrationsDir, "rollback/0297_policy_controls.down.sql"), "utf8")

function protectFiles(pathPattern: string): Policy.Rule[] {
  return (["write", "delete"] as const).map((intent) => ({
    permission: "*",
    pattern: "*",
    intent,
    pathPattern,
    action: "deny" as const,
  }))
}

const CAPABILITY_DEFAULT_POLICY_RULES: Readonly<Record<string, readonly Policy.Rule[]>> = {
  "Block destructive commands": [
    { permission: "*", pattern: "*", intent: "delete", recursive: true, action: "deny" },
    { permission: "capability:git_destructive", pattern: "*", action: "deny" },
  ],
  "Protect environment files": [
    ...protectFiles("*.env"),
    ...protectFiles("*.env.*"),
    { permission: "*", pattern: "*", intent: "read", pathPattern: "*.env", action: "ask" },
  ],
}

const LEGACY_DEFAULT_POLICY_RULES: Readonly<Record<string, readonly Policy.Rule[]>> = {
  "Block destructive commands": [
    { permission: "bash", pattern: "rm -rf *", action: "deny" },
    { permission: "bash", pattern: "git push --force*", action: "deny" },
  ],
  "Protect environment files": [
    { permission: "edit", pattern: "*.env", action: "deny" },
    { permission: "edit", pattern: "*.env.*", action: "deny" },
    { permission: "read", pattern: "*.env", action: "ask" },
  ],
}

describe("seeded default policies", () => {
  it("are the three policies every new tenant starts with", () => {
    expect(DEFAULT_POLICIES.map((policy) => [policy.name, policy.priority])).toEqual([
      ["Block destructive commands", 100],
      ["Protect environment files", 90],
      ["Allow all standard tools", 0],
    ])
  })

  it("hold only valid policy rules", () => {
    for (const policy of DEFAULT_POLICIES) {
      for (const rule of policy.rules) expect(Policy.Rule.parse(rule)).toEqual(rule)
    }
  })

  it("never pre-fill a shell-specific command pattern", () => {
    for (const policy of DEFAULT_POLICIES) {
      for (const rule of policy.rules) {
        expect(rule.permission === "bash" || rule.permission === "shell").toBe(false)
        expect(rule.pattern).toBe("*")
      }
    }
  })

  it("block destructive actions with the organisation control instead of hand-written rules", () => {
    const destructive = DEFAULT_POLICIES.find((policy) => policy.name === "Block destructive commands")
    expect(destructive?.rules).toEqual([])
    expect(destructive?.controls).toEqual([{ id: "block_destructive", version: 1, params: {} }])
  })

  it("protect environment files with the sensitive files control and keep the rest as rules", () => {
    const environment = DEFAULT_POLICIES.find((policy) => policy.name === "Protect environment files")
    expect(environment?.controls).toEqual([{ id: "protect_sensitive_files", version: 1, params: { groups: ["env"] } }])
    expect(
      environment?.rules.filter((rule) => rule.action === "deny").map((rule) => [rule.intent, rule.pathPattern]),
    ).toEqual([
      ["write", "*.env.*"],
      ["delete", "*.env.*"],
    ])
    expect(environment?.rules.find((rule) => rule.action === "ask")).toEqual({
      permission: "*",
      pattern: "*",
      intent: "read",
      pathPattern: "*.env",
      action: "ask",
    })
  })

  it("were what migration 0290 rewrote an untouched legacy seed to", () => {
    for (const [name, legacy] of Object.entries(LEGACY_DEFAULT_POLICY_RULES)) {
      const capability = CAPABILITY_DEFAULT_POLICY_RULES[name]
      expect(capability).toBeDefined()
      expect(migration).toContain(`'${JSON.stringify(legacy)}'::jsonb`)
      expect(migration).toContain(`'${JSON.stringify(capability)}'::jsonb`)
    }
  })

  it("are what migration 0297 rewrites an untouched capability seed to, and its rollback restores", () => {
    for (const [name, capability] of Object.entries(CAPABILITY_DEFAULT_POLICY_RULES)) {
      const current = DEFAULT_POLICIES.find((policy) => policy.name === name)
      expect(current).toBeDefined()
      for (const sql of [controlsMigration, controlsRollback]) {
        expect(sql).toContain(`'${JSON.stringify(capability)}'::jsonb`)
        expect(sql).toContain(`'${JSON.stringify(current?.rules)}'::jsonb`)
        expect(sql).toContain(`'${JSON.stringify(current?.controls)}'::jsonb`)
      }
    }
  })

  it("deny at least what the capability seed denied for engines that predate controls", () => {
    for (const [name, capability] of Object.entries(CAPABILITY_DEFAULT_POLICY_RULES)) {
      const current = DEFAULT_POLICIES.find((policy) => policy.name === name)
      const delivered = [...(current?.rules ?? []), ...(current?.controls ?? []).flatMap(legacyControlRules)]
      const deniedPermissions = new Set(
        delivered
          .filter((rule) => rule.action === "deny")
          .map((rule) => `${rule.permission}:${rule.pathPattern ?? ""}`),
      )
      for (const rule of capability.filter((entry) => entry.action === "deny" && entry.intent !== "delete")) {
        expect(deniedPermissions.has(`${rule.permission}:${rule.pathPattern ?? ""}`)).toBe(true)
      }
    }
  })
})

describe("seeded default policy rows", () => {
  it("give every seeded rule its own new id and keep the rules as defined", () => {
    const rows = defaultPolicyRows("a1000000-0000-4000-8000-000000000001")
    const ids = rows.flatMap((row) => row.rules.map((rule) => rule.ruleId))
    expect(ids.every((id) => isUuidV7(id))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
    expect(rows.map((row) => row.rules.map(({ ruleId: _ruleId, ...rule }) => rule))).toEqual(
      DEFAULT_POLICIES.map((policy) => [...policy.rules]),
    )
    const again = defaultPolicyRows("a1000000-0000-4000-8000-000000000002").flatMap((row) =>
      row.rules.map((rule) => rule.ruleId),
    )
    expect(again.some((id) => ids.includes(id))).toBe(false)
  })
})
