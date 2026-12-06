import { describe, expect, it } from "bun:test"
import z from "zod"
import { RoutingRule } from "../schemas/routing-rule"
import { PersonaRouting } from "./routing"

const FIXTURE = new URL("../../../engine-config-rs/fixtures/persona-routing.parity.json", import.meta.url)

const FixtureCase = z.strictObject({
  description: z.string().min(1),
  rules: z.array(RoutingRule.Info),
  input: z.strictObject({ text: z.string(), agentMode: z.enum(["primary", "subagent"]) }),
  expected: RoutingRule.ModelRef.nullable(),
  signals: z
    .strictObject({
      messageLength: z.number().int(),
      fileCount: z.number().int(),
      complexityScore: z.number().int(),
    })
    .optional(),
})

const FixtureFile = z.object({ cases: z.array(FixtureCase).min(1) })

async function fixtureCases(): Promise<z.infer<typeof FixtureCase>[]> {
  return FixtureFile.parse(JSON.parse(await Bun.file(FIXTURE).text())).cases
}

describe("PersonaRouting parity fixtures", () => {
  it("every fixture case selects the expected model", async () => {
    for (const testCase of await fixtureCases()) {
      expect({
        description: testCase.description,
        model: PersonaRouting.route(testCase.rules, testCase.input),
      }).toEqual({ description: testCase.description, model: testCase.expected })
    }
  })

  it("every fixture case measures the expected signals", async () => {
    for (const testCase of await fixtureCases()) {
      if (testCase.signals === undefined) continue
      expect({ description: testCase.description, signals: PersonaRouting.signals(testCase.input.text) }).toEqual({
        description: testCase.description,
        signals: testCase.signals,
      })
    }
  })

  it("every fixture rule is one the console accepts", async () => {
    const rules = (await fixtureCases()).flatMap((testCase) => testCase.rules)
    expect(rules.length).toBeGreaterThan(0)
    for (const rule of rules) expect(RoutingRule.Info.safeParse(rule).success).toBe(true)
  })
})

describe("PersonaRouting", () => {
  const rule = (modelId: string, priority: number): PersonaRouting.Rule => ({
    conditions: [{ type: "message_length", operator: "gte", value: 0 }],
    model: { providerId: "gateway", modelId },
    priority,
  })

  it("does not reorder the caller's rules", () => {
    const rules = [rule("b", 2), rule("a", 1)]
    expect(PersonaRouting.route(rules, { text: "x", agentMode: "primary" })).toEqual({
      providerId: "gateway",
      modelId: "a",
    })
    expect(rules.map((entry) => entry.model.modelId)).toEqual(["b", "a"])
  })

  it("an unknown condition type never matches", () => {
    const unknown: PersonaRouting.Rule = {
      conditions: [{ type: "token_count", operator: "gte", value: 0 }],
      model: { providerId: "gateway", modelId: "a" },
      priority: 0,
    }
    expect(PersonaRouting.route([unknown], { text: "x", agentMode: "primary" })).toBeNull()
  })
})
