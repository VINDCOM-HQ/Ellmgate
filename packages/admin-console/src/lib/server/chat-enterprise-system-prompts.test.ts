import { describe, expect, it, mock } from "bun:test"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()

const personaRows: { prompt: string }[] = [{ prompt: "You are the pirate persona." }]

function chain() {
  const query = {
    from: () => query,
    where: () => query,
    limit: async () => personaRows,
  }
  return query
}

mock.module("#db", () => ({ db: () => ({ select: () => chain() }) }))

const tenantInstructionLoads: string[] = []
mock.module("./managed-instructions", () => ({
  loadTenantSystemInstructions: async (tenantId: string) => {
    tenantInstructionLoads.push(tenantId)
    return ["TENANT SYSTEM INSTRUCTION"]
  },
}))

const { buildSystemPrompts } = await import("./chat-enterprise")

const TENANT = "a1000000-0000-4000-8000-000000000001"

describe("buildSystemPrompts", () => {
  it("leaves tenant system instructions to the gateway so they are injected exactly once", async () => {
    const prompts = await buildSystemPrompts(TENANT, "pirate", "user supplied prompt")
    expect(prompts).toEqual(["You are the pirate persona.", "user supplied prompt"])
    expect(prompts.join("\n")).not.toContain("TENANT SYSTEM INSTRUCTION")
    expect(tenantInstructionLoads).toEqual([])
  })

  it("returns no persona prompt for the built-in assistant", async () => {
    expect(await buildSystemPrompts(TENANT, "assistant")).toEqual([])
  })
})
