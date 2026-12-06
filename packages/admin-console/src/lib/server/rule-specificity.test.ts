import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { z } from "zod"
import { compareRuleRank, mostSpecific, ruleSpecificity } from "./rule-specificity"

const Rule = z.object({ permission: z.string(), pattern: z.string() })

const Fixture = z.object({
  ordering: z.array(z.object({ description: z.string(), more: Rule, less: Rule })),
  ties: z.array(z.object({ description: z.string(), first: Rule, second: Rule })),
  tieBreak: z.object({ description: z.string(), weakestFirst: z.array(z.string()) }),
})

const fixture = Fixture.parse(
  JSON.parse(
    readFileSync(
      new URL("../../../../engine-config-rs/fixtures/rule-specificity.parity.json", import.meta.url),
      "utf8",
    ),
  ),
)

const asRule = (rule: z.infer<typeof Rule>, action = "allow") => ({ ...rule, action })

describe("rule specificity, mirrored from the shared engine-config-rs resolver", () => {
  for (const testCase of fixture.ordering) {
    it(testCase.description, () => {
      expect(compareRuleRank(asRule(testCase.more), asRule(testCase.less))).toBeGreaterThan(0)
    })
  }

  for (const testCase of fixture.ties) {
    it(testCase.description, () => {
      expect(ruleSpecificity(testCase.first)).toEqual(ruleSpecificity(testCase.second))
    })
  }

  it(fixture.tieBreak.description, () => {
    const ranked = fixture.tieBreak.weakestFirst.map((action) => ({ permission: "bash", pattern: "a*", action }))
    ranked.slice(1).forEach((rule, index) => {
      const weaker = ranked[index]
      if (weaker === undefined) throw new Error("missing rule")
      expect(compareRuleRank(rule, weaker)).toBeGreaterThan(0)
    })
  })

  it("picks the most specific rule whatever the saved order", () => {
    const rules = [
      { permission: "bash", pattern: "rm *", action: "deny" },
      { permission: "bash", pattern: "*", action: "allow" },
    ]
    expect(mostSpecific(rules)?.action).toBe("deny")
    expect(mostSpecific([...rules].reverse())?.action).toBe("deny")
  })
})
