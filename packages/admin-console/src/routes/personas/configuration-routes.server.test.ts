import { afterAll, describe, expect, it, mock } from "bun:test"

let permitted = true
let categoryReads = 0
mock.module("#lib/server/page-auth.ts", () => ({ guardPageLoad: async (_url: URL, authenticate: () => Promise<unknown>) => authenticate() }))
mock.module("#lib/server/auth.ts", () => ({ requireRole: async (_request: Request, role: string) => {
  if (!permitted || role !== "manage_ai") throw new Error("forbidden")
  return { tenantId: "configured-deployment" }
} }))
let optionReads: string[] = []
mock.module("#lib/server/enterprise-persona-defaults.ts", () => ({ loadEnterprisePersonaToolCategories: async () => { categoryReads++; return [] } }))
mock.module("#lib/server/persona-editor-data.ts", () => ({ loadPersonaEditorData: async (tenantId: string) => { optionReads.push(tenantId); return { tenantId } } }))
const PERSONA_ID = "e1000000-0000-4000-8000-000000000031"
const activityReads: string[] = []
mock.module("#lib/server/department-auth.ts", () => ({ getMergedPermissionFlags: async () => ({ view_all_usage: true }) }))
mock.module("#lib/server/persona-trigger-results.ts", () => ({
  PersonaTriggerResults: {
    personaFor: async (tenantId: string, id: string) => {
      activityReads.push(`${tenantId}:${id}`)
      return id === PERSONA_ID ? { name: "reviewer", harness: null } : null
    },
  },
}))
mock.module("#lib/server/persona-activity.ts", () => ({
  PersonaActivity: {
    usage: async (_auth: unknown, _flags: unknown, name: string) => ({ name }),
    triggers: async () => null,
  },
}))
const routes = [
  ["persona create", await import("./new/+page.server")], ["persona edit", await import("./[id]/+page.server")],
  ["command create", await import("../commands/new/+page.server")], ["command edit", await import("../commands/[id]/+page.server")],
  ["skill create", await import("../skills/new/+page.server")], ["skill edit", await import("../skills/[id]/+page.server")],
  ["MCP create", await import("../mcp-servers/new/+page.server")], ["MCP edit", await import("../mcp-servers/[id]/+page.server")],
  ["MCP access", await import("../mcp-servers/[id]/access/+page.server")],
] as const

describe("configuration page permissions", () => {
  for (const [name, route] of routes) {
    const load = route.load as unknown as (event: { request: Request; url: URL; params: Record<string, string> }) => Promise<unknown>
    const url = new URL("https://console.example.test/configuration")
    it(`${name} refuses access before reading options`, async () => {
      permitted = false
      categoryReads = 0
      optionReads = []
      await expect(load({ request: new Request(url), url, params: {} })).rejects.toThrow("forbidden")
      expect(categoryReads).toBe(0)
      expect(optionReads).toEqual([])
      expect(activityReads).toEqual([])
    })
    it(`${name} allows manage_ai`, async () => {
      permitted = true
      await expect(load({ request: new Request(url), url, params: {} })).resolves.toEqual(
        name === "persona edit"
          ? { enterpriseToolCategories: [], options: { tenantId: "configured-deployment" }, activity: null }
          : name.startsWith("persona")
            ? { enterpriseToolCategories: [], options: { tenantId: "configured-deployment" } }
            : {},
      )
    })
  }
})
describe("persona edit page activity", () => {
  const load = (routes[1][1].load as unknown) as (event: { request: Request; url: URL; params: Record<string, string> }) => Promise<{ activity: unknown }>
  const url = new URL("https://console.example.test/personas/x")

  it("loads the activity of the tenant's own persona only", async () => {
    permitted = true
    activityReads.length = 0
    expect((await load({ request: new Request(url), url, params: { id: PERSONA_ID } })).activity).toEqual({
      name: "reviewer",
      usage: { name: "reviewer" },
      triggers: null,
    })
    expect(activityReads).toEqual([`configured-deployment:${PERSONA_ID}`])
    expect((await load({ request: new Request(url), url, params: { id: "e9000000-0000-4000-8000-000000000039" } })).activity).toBeNull()
    expect((await load({ request: new Request(url), url, params: { id: "not-an-id" } })).activity).toBeNull()
    expect(activityReads).toHaveLength(2)
  })
})

afterAll(() => mock.restore())
