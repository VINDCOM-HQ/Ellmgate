import { beforeEach, describe, expect, mock, test } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { ApiError } from "#lib/server/api-utils.ts"

const calls: string[] = []
const audits: Array<Record<string, unknown>> = []
let role: "admin" | "viewer" | "anonymous" = "admin"
const tenantsTouched: string[] = []
let promoteFails = false

class ConfigSigningKeyRotationError extends Error {
  readonly code = "no_next_key"
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (role === "anonymous") throw new ApiError(401, "Unauthorized")
    if (role !== "admin") throw new ApiError(403, "Forbidden")
    return { tenantId: "11111111-1111-4111-8111-111111111111", userId: "u", email: "a@example.test", roles: [] }
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  ConfigSigningKeyRotationError,
  listConfigSigningKeys: async (tenantId: string) => {
    tenantsTouched.push(tenantId)
    return [{ kid: "k1_AAAAAAAAAAAAAAAA", status: "active" }]
  },
  prepareRotation: async (tenantId: string) => {
    tenantsTouched.push(tenantId)
    calls.push("prepare")
    return { kid: "k1_BBBBBBBBBBBBBBBB" }
  },
  promoteRotation: async () => {
    calls.push("promote")
    if (promoteFails) throw new ConfigSigningKeyRotationError("No prepared config signing key to promote")
    return { kid: "k1_BBBBBBBBBBBBBBBB" }
  },
}))

const listing = await import("./+server")
const rotations = await import("./rotations/+server")
const promotions = await import("./promotions/+server")
const route = {
  GET: listing.GET,
  POST: (event: { request: Request }) => {
    const step = event.request.headers.get("x-test-step")
    return step === "promote" ? promotions.POST(event as never) : rotations.POST(event as never)
  },
}

function post(body: { action?: string } & Record<string, unknown>): Request {
  const { action, ...rest } = body
  const path = action === "promote" ? "promotions" : "rotations"
  return new Request(`https://console.example.test/api/v1/settings/config-signing-key/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-test-step": action === "promote" ? "promote" : "prepare" },
    body: JSON.stringify(action === "delete" ? { action } : rest),
  })
}

beforeEach(() => {
  calls.length = 0
  audits.length = 0
  tenantsTouched.length = 0
  role = "admin"
  promoteFails = false
})

describe("config signing key settings route", () => {
  test("admins list keys without caching", async () => {
    const response = await route.GET({ request: new Request("https://console.example.test/x") } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
  })

  test("non-admins are refused", async () => {
    role = "viewer"
    const response = await route.POST({ request: post({ action: "prepare" }) } as never)
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  test("prepare and promote are audited with the key id only", async () => {
    await route.POST({ request: post({ action: "prepare" }) } as never)
    await route.POST({ request: post({ action: "promote" }) } as never)
    expect(calls).toEqual(["prepare", "promote"])
    expect(audits.map((entry) => entry.action)).toEqual([
      "config_signing_key.rotation_prepared",
      "config_signing_key.rotation_promoted",
    ])
    expect(audits[0]?.details).toEqual({
      kid: "k1_BBBBBBBBBBBBBBBB",
      change: { v: 1, fields: ["kid"], masked: [] },
    })
    expect(audits[1]?.details).toEqual(
      expect.objectContaining({ change: { v: 1, fields: ["status", "activatedAt"], masked: [] } }),
    )
  })

  test("promoting without a prepared key is a conflict", async () => {
    promoteFails = true
    const response = await route.POST({ request: post({ action: "promote" }) } as never)
    expect(response.status).toBe(409)
  })

  test("a body with any field is rejected by validation", async () => {
    const response = await route.POST({ request: post({ action: "delete" }) } as never)
    expect(response.status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe("config signing key settings route access", () => {
  test("answers 401 without a session on both methods", async () => {
    role = "anonymous"
    expect((await route.GET({ request: new Request("https://console.example.test/x") } as never)).status).toBe(401)
    expect((await route.POST({ request: post({ action: "prepare" }) } as never)).status).toBe(401)
    expect(calls).toEqual([])
  })

  test("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/settings/config-signing-key/rotations", "POST")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/settings/config-signing-key/promotions", "POST")).toBe(true)
  })

  test("rotates the caller's tenant only and refuses a body that names a foreign tenant", async () => {
    expect(
      (
        await route.POST({
          request: post({ action: "prepare", tenantId: "f9000000-0000-4000-8000-000000000009" }),
        } as never)
      ).status,
    ).toBe(400)
    expect(calls).toEqual([])
    expect((await route.POST({ request: post({ action: "prepare" }) } as never)).status).toBe(200)
    expect(new Set(tenantsTouched)).toEqual(new Set(["11111111-1111-4111-8111-111111111111"]))
  })
})
