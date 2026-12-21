import { describe, expect, it } from "bun:test"
import type { AgentConfigSources } from "./managed-config-sources"

const { withEditionLimits } = await import("./managed-config-builder")
const { deliverPersonas } = await import("./persona-delivery")

const at = (day: number) => new Date(`2026-01-0${day}T00:00:00Z`)
const model = (n: number) => ({
  id: `11111111-0000-4000-8000-00000000000${n}`,
  modelId: `model-${n}`,
  createdAt: at(n),
})
const persona = (n: number, name: string) => ({
  id: `22222222-0000-4000-8000-00000000000${n}`,
  name,
  enabled: true,
  createdAt: at(n),
})
const policy = (n: number) => ({ id: `33333333-0000-4000-8000-00000000000${n}`, enabled: true, createdAt: at(n) })

const sources = {
  llmConfigs: [model(4), model(1), model(3), model(2)],
  personas: [persona(1, "build"), persona(2, "alpha"), persona(3, "beta"), persona(4, "gamma")],
  policies: [1, 2, 3, 4, 5, 6, 7].map(policy),
} as unknown as AgentConfigSources

const tenant = { defaultPersonaName: null, consoleAssistantPersonaName: "gamma", defaultAgents: null }

describe("withEditionLimits for the managed agent config", () => {
  it("withholds models past the Community limit and switches off extra custom personas", () => {
    const limited = withEditionLimits(sources, tenant, { licensed: true, tier: "community" })
    expect(limited.llmConfigs.map((row) => row.modelId)).toEqual(["model-1", "model-3", "model-2"])
    expect(limited.personas.map((row) => [row.name, row.enabled])).toEqual([
      ["build", true],
      ["alpha", true],
      ["beta", false],
      ["gamma", true],
    ])
  })

  it("ships no harness for a persona paused for the Community cap", () => {
    const withHarness = {
      ...sources,
      personas: sources.personas.map((row) => ({
        ...row,
        description: null,
        specialty: null,
        mode: "subagent",
        prompt: `You are ${row.name}.`,
        color: null,
        hidden: false,
        modelStrategy: "inherit",
        model: null,
        routingRules: [],
        permission: {},
        harness: { version: 1, workingRules: `Harness of ${row.name}.` },
      })),
    } as unknown as AgentConfigSources
    const limited = withEditionLimits(withHarness, tenant, { licensed: true, tier: "community" })
    const delivered = deliverPersonas({
      rows: limited.personas,
      availability: [],
      tenantDisabled: [],
      consoleAssistantPersonaName: tenant.consoleAssistantPersonaName,
      improvement: null,
      caller: { tenantId: "t", userId: null, roleIds: [], departmentIds: [] },
    })
    expect(delivered.personas.map((entry) => entry.name)).toEqual(["build", "alpha"])
    expect(JSON.stringify(delivered)).not.toContain("Harness of beta.")
    expect(delivered.personas.find((entry) => entry.name === "alpha")?.harness?.workingRules).toBe("Harness of alpha.")
  })

  it("delivers every policy whatever the edition", () => {
    expect(withEditionLimits(sources, tenant, { licensed: false, tier: "community" }).policies).toHaveLength(7)
  })

  it("leaves everything as stored in Enterprise and does not change the input", () => {
    const full = withEditionLimits(sources, tenant, { licensed: true, tier: "enterprise" })
    expect(full.llmConfigs).toHaveLength(4)
    expect(full.personas.every((row) => row.enabled)).toBe(true)
    expect(sources.personas.every((row) => row.enabled)).toBe(true)
  })
})
