import { describe, expect, it } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"
import { policyPackAdapter } from "./config-pack-tables"

const dialect = new PgDialect()

function storedRules(value: unknown): { ruleId?: string; permission?: string; pattern?: string }[] {
  const [text] = dialect.sqlToQuery(value as SQL).params
  return JSON.parse(String(text)) as { ruleId?: string; permission?: string; pattern?: string }[]
}

describe("policies imported from a config pack", () => {
  it("get new rule ids whatever ids the pack carried", () => {
    const carried = "019b0a52-7c00-7a3e-9d41-5b2f8c6e5a01"
    const values = policyPackAdapter.build({
      name: "Imported",
      type: "tool",
      rules: [
        { ruleId: carried, permission: "bash", pattern: "rm *", action: "deny" },
        { permission: "read", pattern: "*", action: "allow" },
      ],
    })
    const rules = storedRules(values.rules)
    expect(rules.map((rule) => rule.permission)).toEqual(["bash", "read"])
    expect(rules.every((rule) => typeof rule.ruleId === "string" && isUuidV7(rule.ruleId))).toBe(true)
    expect(rules.some((rule) => rule.ruleId === carried)).toBe(false)
  })

  it("leave content filter rules without ids", () => {
    const values = policyPackAdapter.build({ name: "Filter", type: "content_filter", rules: [{ pattern: "secret" }] })
    expect(storedRules(values.rules)).toEqual([{ pattern: "secret" }])
  })
})
