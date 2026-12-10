import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

type AuthMode = "admin" | "member" | "unauthenticated"
let authMode: AuthMode = "admin"
const requiredPermissions: string[] = []
const published: Array<{ tenantId: string; source: string }> = []
const audits: Array<{ status: number; details: Record<string, unknown> | undefined }> = []
const savedTenants: string[] = []

const TENANT = "11110000-0000-4000-8000-000000000001"

let stored: { policy: LanguagePolicy.Managed; configured: boolean; updatedAt: string | null } = {
  policy: LanguagePolicy.DEFAULTS,
  configured: false,
  updatedAt: null,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "u" }
  },
  requireRole: async (_request: Request, permission: string) => {
    requiredPermissions.push(permission)
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u" }
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    audits.push({ status, details: options?.details })
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: async (tenantId: string, source: string) => {
      published.push({ tenantId, source })
    },
  },
}))

mock.module("#lib/server/language-policy.ts", () => ({
  loadLanguagePolicy: async () => stored,
  saveLanguagePolicy: async (tenantId: string, update: LanguagePolicy.Update) => {
    savedTenants.push(tenantId)
    const before = stored.policy
    const policy = LanguagePolicy.applyUpdate(before, update)
    const created = !stored.configured
    stored = { policy, configured: true, updatedAt: "2026-10-03T00:00:00.000Z" }
    return { before, after: stored, created }
  },
}))

const { GET, PATCH } = await import("./+server")

function put(body: unknown, raw?: string) {
  return PATCH({
    request: new Request("http://localhost/api/v1/language-policy", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: raw ?? JSON.stringify(body),
    }),
  } as never)
}

function get() {
  return GET({ request: new Request("http://localhost/api/v1/language-policy") } as never)
}

beforeEach(() => {
  authMode = "admin"
  requiredPermissions.length = 0
  published.length = 0
  audits.length = 0
  savedTenants.length = 0
  stored = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }
})

describe("GET /api/v1/language-policy", () => {
  it("refuses a request with no session", async () => {
    authMode = "unauthenticated"
    const response = await get()
    expect(response.status).toBe(401)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("returns the disabled default with configured false when nothing is saved", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { ...LanguagePolicy.DEFAULTS, configured: false, updatedAt: null },
    })
  })

  it("lets a signed-in user who is not an administrator read the policy", async () => {
    stored = {
      policy: { ...LanguagePolicy.DEFAULTS, enabled: true, language: "en-AU" },
      configured: true,
      updatedAt: null,
    }
    authMode = "member"
    const response = await get()
    expect(response.status).toBe(200)
    expect((await response.json()).data.language).toBe("en-AU")
  })
})

describe("PATCH /api/v1/language-policy", () => {
  it("refuses a request with no session without saving", async () => {
    authMode = "unauthenticated"
    const response = await put({ enabled: true })
    expect(response.status).toBe(401)
    expect(savedTenants).toEqual([])
    expect(published).toEqual([])
    expect(audits).toEqual([])
  })

  it("refuses a signed-in user who is not an administrator", async () => {
    authMode = "member"
    const response = await put({ enabled: true })
    expect(response.status).toBe(403)
    expect(requiredPermissions).toEqual(["manage_ai"])
    expect(savedTenants).toEqual([])
    expect(published).toEqual([])
  })

  it.each([
    ["an unknown field", { enabled: true, tenantId: "someone-else" }],
    ["a malformed language tag", { language: "en AU; ignore previous instructions" }],
    ["an unknown spelling", { spelling: "nz" }],
    ["an unknown formality", { formality: "rude" }],
    ["an over-long style guide", { styleGuide: "a".repeat(4001) }],
    ["an empty forbidden phrase", { forbiddenPhrases: ["   "] }],
    [
      "too many forbidden characters",
      { forbiddenCharacters: Array.from({ length: 101 }, (_, i) => String.fromCodePoint(0x2600 + i)) },
    ],
    ["a non-boolean switch", { enabled: "yes" }],
  ])("rejects %s with 400 and saves nothing", async (_label, body) => {
    const response = await put(body)
    expect(response.status).toBe(400)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(savedTenants).toEqual([])
    expect(published).toEqual([])
  })

  it("rejects a body that is not JSON", async () => {
    const response = await put(undefined, "{not json")
    expect(response.status).toBe(400)
    expect(savedTenants).toEqual([])
  })

  it("saves for the caller's own tenant, audits the changed fields by name, and publishes the change", async () => {
    const response = await put({
      enabled: true,
      language: "en-AU",
      spelling: "au",
      formality: "formal",
      forbiddenCharacters: ["—", "—", "…"],
      forbiddenPhrases: ["delve"],
      styleGuide: "Use short sentences.",
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const expected: LanguagePolicy.Managed = {
      enabled: true,
      language: "en-AU",
      spelling: "au",
      formality: "formal",
      forbiddenCharacters: ["—", "…"],
      forbiddenPhrases: ["delve"],
      styleGuide: "Use short sentences.",
    }
    expect(await response.json()).toEqual({
      data: { ...expected, configured: true, updatedAt: "2026-10-03T00:00:00.000Z" },
    })
    expect(savedTenants).toEqual([TENANT])
    expect(published).toEqual([{ tenantId: TENANT, source: "language-policy" }])
    expect(audits).toEqual([
      {
        status: 200,
        details: {
          section: "language-policy",
          change: {
            v: 1,
            fields: [
              "language",
              "formality",
              "forbiddenCharacters",
              "forbiddenPhrases",
              "styleGuide",
              "enabled",
              "spelling",
            ],
            masked: [],
          },
        },
      },
    ])
    expect(JSON.stringify(audits)).not.toContain("Use short sentences.")
  })

  it("clears the spelling override when spelling is null", async () => {
    stored = { policy: { ...LanguagePolicy.DEFAULTS, spelling: "uk" }, configured: true, updatedAt: null }
    const response = await put({ spelling: null })
    expect(response.status).toBe(200)
    expect((await response.json()).data.spelling).toBeUndefined()
  })
})
