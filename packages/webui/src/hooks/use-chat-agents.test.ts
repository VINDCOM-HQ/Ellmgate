import { describe, expect, it } from "bun:test"
import type { SelectablePersona } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { WebuiBootstrap } from "@vindcom/platform-core/config/managed-config-webui"
import { resolveInitialAgent, startingAgentOf, toChatAgentOptions } from "./use-chat-agents"

function row(overrides: Partial<SelectablePersona> & Pick<SelectablePersona, "name">): SelectablePersona {
  return {
    description: null,
    mode: "primary",
    hidden: false,
    enabled: true,
    permission: {},
    color: null,
    ...overrides,
  }
}

describe("toChatAgentOptions", () => {
  it("maps admin-console selectable personas to chat agent options", () => {
    const agents = toChatAgentOptions([
      row({ name: "general", description: "General-purpose agent", mode: "primary" }),
      row({ name: "explore", mode: "subagent" }),
      row({ name: "plan", mode: "all" }),
    ])
    expect(agents.map((a) => a.name)).toEqual(["general", "plan"])
    expect(agents[0]?.description).toBe("General-purpose agent")
  })

  it("carries a persona colour only when it is a six digit hex colour", () => {
    const agents = toChatAgentOptions([
      row({ name: "analyst", color: "#0EA5E9" }),
      row({ name: "builder", color: "#0ea5e9;background:url(https://example.test/x)" }),
      row({ name: "critic", color: "#0ea" }),
      row({ name: "drafter", color: null }),
    ])
    expect(agents.map((a) => [a.name, a.color])).toEqual([
      ["analyst", "#0EA5E9"],
      ["builder", undefined],
      ["critic", undefined],
      ["drafter", undefined],
    ])
    expect(agents.slice(1).every((a) => !("color" in a))).toBe(true)
  })
})

describe("resolveInitialAgent", () => {
  const agents = toChatAgentOptions([row({ name: "analyst" }), row({ name: "reviewer" }), row({ name: "writer" })])

  it("keeps the agent the user picked before while it is still offered", () => {
    expect(resolveInitialAgent(agents, "reviewer", "writer")).toBe("writer")
  })

  it("starts on the default the console resolved when the user has not picked one", () => {
    expect(resolveInitialAgent(agents, "reviewer", null)).toBe("reviewer")
    expect(resolveInitialAgent(agents, "reviewer", "retired")).toBe("reviewer")
  })

  it("starts on the first offered agent only when there is no usable default", () => {
    expect(resolveInitialAgent(agents, undefined, null)).toBe("analyst")
    expect(resolveInitialAgent(agents, "hidden-elsewhere", null)).toBe("analyst")
  })
})

describe("startingAgentOf", () => {
  it("reads the WebUI default from the bootstrap config the console sent", () => {
    const config = { defaultAgents: { webui: "reviewer" }, personas: [] }
    expect(startingAgentOf(config)).toBe("reviewer")
    expect(startingAgentOf(config)).toBe(WebuiBootstrap.defaultAgent(config))
  })

  it("reads nothing from a config without one", () => {
    expect(startingAgentOf({})).toBeUndefined()
  })
})
