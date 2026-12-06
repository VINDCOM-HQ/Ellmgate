import { describe, expect, it, mock } from "bun:test"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"

mock.module("#db", () => ({ db: () => ({}) }))

const { toGatewayPersona } = await import("./gateway-personas")

const base = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "router",
  description: null,
  mode: "primary",
  color: null,
  prompt: "You route.",
  enabled: true,
  hidden: false,
  model: { providerId: "openai", modelId: "gpt-4o-mini" },
  permission: {},
}

const rule = {
  conditions: [{ type: "keyword_match", operator: "matches", value: "deploy" }],
  model: { providerId: "openai", modelId: "gpt-4o" },
  priority: 0,
}

describe("the persona the gateway reads", () => {
  it("carries a routed persona's strategy and rules so the gateway can choose the model", () => {
    const persona = toGatewayPersona({ ...base, modelStrategy: "routed", routingRules: [rule] })
    expect(persona.modelStrategy).toBe("routed")
    expect(persona.routingRules).toEqual([rule])
    expect(GatewayCatalogueApi.Persona.parse(persona)).toEqual(persona)
  })

  it("carries a fixed persona's strategy with its model", () => {
    const persona = toGatewayPersona({ ...base, modelStrategy: "fixed", routingRules: [] })
    expect(persona.modelStrategy).toBe("fixed")
    expect(persona.model).toEqual({ providerId: "openai", modelId: "gpt-4o-mini" })
  })

  it("skips a stored rule that cannot be read, as the engine does", () => {
    const unreadable = { conditions: [], model: { providerId: "openai", modelId: "broken" }, priority: 0 }
    const persona = toGatewayPersona({ ...base, modelStrategy: "routed", routingRules: [unreadable, rule] })
    expect(persona.routingRules).toEqual([rule])
  })

  it("refuses a stored strategy the contract does not know rather than serving it as inherit", () => {
    expect(() => toGatewayPersona({ ...base, modelStrategy: "random", routingRules: [] })).toThrow()
  })

  it("refuses a persona without a strategy in the contract", () => {
    const { modelStrategy: _omitted, ...withoutStrategy } = toGatewayPersona({
      ...base,
      modelStrategy: "inherit",
      routingRules: [],
    })
    expect(GatewayCatalogueApi.Persona.safeParse(withoutStrategy).success).toBe(false)
  })
})
