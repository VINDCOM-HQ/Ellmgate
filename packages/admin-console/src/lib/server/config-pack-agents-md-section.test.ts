import { beforeEach, describe, expect, mock, test } from "bun:test"
import { parse } from "yaml"
import type { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

mock.module("#db", () => ({
  db: () => {
    throw new Error("Database access was not expected")
  },
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

const SOURCE = "11110000-0000-4000-8000-000000000001"
const TARGET = "22220000-0000-4000-8000-000000000002"

const exported: AgentsMd.PackEntry[] = [
  { name: "Backend", description: "API teams", content: "# Backend\n\n- Run the tests.\n", isDefault: false },
  { name: "Everyone", description: "", content: "# Everyone\n", isDefault: true },
]
const exportCalls: string[] = []
const applied: Array<{ tenantId: string; data: unknown; strategy: string }> = []

mock.module("#lib/server/config-pack-agents-md.ts", () => ({
  exportPackAgentsMdTemplates: async (tenantId: string) => {
    exportCalls.push(tenantId)
    return exported
  },
  applyPackAgentsMdTemplates: async (tenantId: string, data: unknown, strategy: string) => {
    applied.push({ tenantId, data, strategy })
    return { created: Array.isArray(data) ? data.length : 0, updated: 0, skipped: 0, errors: [] }
  },
}))

const { applyPack, assemblePack, previewPack, SECTION_DESCRIPTORS, SECTION_KEYS } = await import("./config-pack")

const meta = { name: "Pack", description: "", exportedBy: "admin@example.test" }

beforeEach(() => {
  exportCalls.length = 0
  applied.length = 0
})

describe("agentsMdTemplates config pack section", () => {
  test("is a described collections section", () => {
    expect(SECTION_KEYS).toContain("agentsMdTemplates")
    expect(SECTION_DESCRIPTORS.find((section) => section.key === "agentsMdTemplates")?.group).toBe("collections")
  })

  test("exports name, description, content and isDefault only, without assignments", async () => {
    const yaml = await assemblePack(SOURCE, ["agentsMdTemplates"], meta)
    expect(exportCalls).toEqual([SOURCE])
    const pack = parse(yaml) as Record<string, unknown>
    expect(pack.agentsMdTemplates).toEqual(exported)
    expect(yaml).not.toContain("contentSha256")
    expect(yaml).not.toContain("assignment")
    expect(yaml).not.toContain(SOURCE)
  })

  test("previews the section with its item count", async () => {
    const yaml = await assemblePack(SOURCE, ["agentsMdTemplates"], meta)
    expect(previewPack(yaml).sections.agentsMdTemplates).toEqual({ count: 2, valid: true, errors: [] })
  })

  test("round-trips the exported entries into the target tenant with the chosen strategy", async () => {
    const yaml = await assemblePack(SOURCE, ["agentsMdTemplates"], meta)
    const result = await applyPack(TARGET, yaml, ["agentsMdTemplates"], "skip")
    expect(applied).toEqual([{ tenantId: TARGET, data: exported, strategy: "skip" }])
    expect(result.agentsMdTemplates).toEqual({ created: 2, updated: 0, skipped: 0, errors: [] })
  })
})
