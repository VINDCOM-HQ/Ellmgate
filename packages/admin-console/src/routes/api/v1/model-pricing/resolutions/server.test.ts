import { beforeEach, describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"
import {
  PRINCIPALS,
  createSessionAccess,
  isCsrfGuarded,
  sessionEvent,
} from "#lib/server/session-route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualModelsDev from "#lib/server/models-dev.ts"

const PATH = "/api/v1/model-pricing/resolutions"

const access = createSessionAccess()
let stored: unknown = null
let catalogueReads = 0

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
mock.module("#lib/server/models-dev.ts", () => ({
  ...actualModelsDev,
  readModelsDevCatalog: async () => {
    catalogueReads += 1
    return stored
  },
}))

const { POST } = await import("./+server")

const resolve = (body: unknown, csrf: boolean | string = true) =>
  POST(sessionEvent(`http://localhost${PATH}`, { method: "POST", body, csrf }))

const CATALOGUE = {
  anthropic: {
    id: "anthropic",
    name: "Anthropic",
    models: {
      "claude-x": { id: "claude-x", name: "Claude X", cost: { input: 3, output: 15, cache_read: 0.3 } },
    },
  },
  openai: {
    id: "openai",
    name: "OpenAI",
    models: { "gpt-free": { id: "gpt-free", name: "GPT Free", cost: { input: 0, output: 0 } } },
  },
}

type Body = { data?: Record<string, unknown>; error?: { code: string; message: string } }

beforeEach(() => {
  access.signIn(PRINCIPALS.admin)
  stored = CATALOGUE
  catalogueReads = 0
})

describe("POST /api/v1/model-pricing/resolutions", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await resolve({ providerId: "anthropic", modelId: "claude-x" })).status).toBe(401)
    expect(catalogueReads).toBe(0)
  })

  it("answers 403 to a member", async () => {
    access.signIn(PRINCIPALS.member)
    expect((await resolve({ providerId: "anthropic", modelId: "claude-x" })).status).toBe(403)
    expect(catalogueReads).toBe(0)
  })

  it("answers 403 without the CSRF token", async () => {
    expect(isCsrfGuarded(PATH, "POST")).toBe(true)
    expect((await resolve({ providerId: "anthropic", modelId: "claude-x" }, false)).status).toBe(403)
    expect((await resolve({ providerId: "anthropic", modelId: "claude-x" }, "forged-token")).status).toBe(403)
    expect(catalogueReads).toBe(0)
  })

  it("answers 400 to an invalid body, including one that names a tenant", async () => {
    for (const body of [
      {},
      { providerId: "", modelId: "x" },
      { providerId: "openai", modelId: "x".repeat(256) },
      { providerId: "openai", modelId: "gpt-free", tenantId: FOREIGN_TENANT_ID },
    ]) {
      expect((await resolve(body)).status).toBe(400)
    }
    expect(catalogueReads).toBe(0)
  })

  it("returns the models.dev rate with cache rates completed as the valuation does", async () => {
    const response = await resolve({ providerId: "anthropic", modelId: "claude-x" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(((await response.json()) as Body).data).toEqual({
      providerId: "anthropic",
      modelId: "claude-x",
      source: "models_dev",
      rates: { inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3, cacheWritePerMillion: 3 },
    })
  })

  it("returns a catalogue rate of zero as a free model", async () => {
    const response = await resolve({ providerId: "openai", modelId: "gpt-free" })
    expect(((await response.json()) as Body).data?.rates).toEqual({
      inputPerMillion: 0,
      outputPerMillion: 0,
      cacheReadPerMillion: 0,
      cacheWritePerMillion: 0,
    })
  })

  it("falls back to the known embedding table", async () => {
    const response = await resolve({ providerId: "openai", modelId: "text-embedding-3-small" })
    expect(response.status).toBe(200)
    const data = ((await response.json()) as Body).data
    expect(data?.source).toBe("known_embedding")
    expect((data?.rates as { inputPerMillion: number }).inputPerMillion).toBe(0.02)
  })

  it("answers 404 not_found for a model in neither source", async () => {
    const response = await resolve({ providerId: "openai", modelId: "gpt-unknown" })
    expect(response.status).toBe(404)
    expect(((await response.json()) as Body).error?.code).toBe("not_found")
  })

  it("answers 503 model_catalog_not_loaded with Retry-After before the catalogue is loaded", async () => {
    stored = null
    const response = await resolve({ providerId: "openai", modelId: "text-embedding-3-small" })
    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("60")
    expect(((await response.json()) as Body).error?.code).toBe("model_catalog_not_loaded")
  })
})
