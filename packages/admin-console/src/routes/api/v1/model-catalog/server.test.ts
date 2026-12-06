import { beforeEach, describe, expect, it, mock } from "bun:test"
import { adminPrincipal, createAccessSimulator, principal, routeEvent } from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualModelsDev from "#lib/server/models-dev.ts"

const PATH = "/api/v1/model-catalog"

const access = createAccessSimulator()

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
let stored: unknown = {
  openai: { models: { "gpt-test": { id: "gpt-test", name: "GPT Test", release_date: "2026-01-01" } } },
}
let liveFetches = 0

mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  readModelsDevCatalog: async () => stored,
  refreshModelsDevCatalog: async () => {
    liveFetches += 1
  },
}))

const { GET } = await import("./+server")

const read = () => GET(routeEvent(`http://localhost${PATH}`, { method: "GET" }))

beforeEach(() => {
  access.signIn(adminPrincipal())
  liveFetches = 0
  stored = {
    openai: { models: { "gpt-test": { id: "gpt-test", name: "GPT Test", release_date: "2026-01-01" } } },
  }
})

describe("/api/v1/model-catalog", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read()).status).toBe(401)
  })

  it("lets any signed-in member read the public catalogue", async () => {
    access.signIn(principal())
    const response = await read()
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: Array<{ id: string }> }
    expect(body.data.map((provider) => provider.id)).toContain("openai")
  })

  it("answers 503 model_catalog_not_loaded with Retry-After on a cold store, and never fetches live", async () => {
    stored = null
    const response = await read()
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("60")
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("model_catalog_not_loaded")
    expect(liveFetches).toBe(0)
  })

  it("no longer accepts a refresh on the catalogue itself", async () => {
    const module: Record<string, unknown> = await import("./+server")
    expect(module.POST).toBeUndefined()
  })
})
