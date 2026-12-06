import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"

const TENANT = "11111111-1111-4111-8111-111111111111"
const LICENCE_MESSAGE = "This feature requires an Enterprise license."

const state = { authenticated: true, licensed: true, features: [] as string[] }

const admin = () => ({
  tenantId: TENANT,
  userId: "admin-sub",
  email: "admin@example.com",
  roles: [],
  session: { id: "s", csrfToken: "csrf", idpType: "oidc" },
})

mock.module("@vindcom/bot-console", () => {
  throw new Error("Cannot find package '@vindcom/bot-console'")
})
mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication failed")
    return admin()
  },
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication failed")
    return admin()
  },
  validateCsrf: () => {},
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireEnterpriseFeature: async (_tenant: string, feature: string) => {
    state.features.push(feature)
    if (!state.licensed) throw new ApiError(403, LICENCE_MESSAGE, "license_required")
  },
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => state.licensed,
}))

const hosts = await import("./+server")
const host = await import("./[id]/+server")
const suspend = await import("./[id]/suspension/+server")
const settings = await import("../bot-host-settings/+server")
const discordLinks = await import("../bot-host-discord-links/+server")
const lease = await import("../device/bot-host/lease/+server")
const leaseRenewals = await import("../device/bot-host/lease/renewals/+server")
const turnConfig = await import("../device/bot-host/turn-config/+server")
const discordLink = await import("../me/discord-link/+server")
const discordConnect = await import("../me/discord-link/authorizations/+server")

type Handler = (event: never) => Promise<Response>

function call(handler: unknown, path: string, method = "GET", params: Record<string, string> = {}): Promise<Response> {
  const request = new Request(`https://console.example.com${path}`, {
    method,
    headers: { "content-type": "application/json", "x-csrf-token": "csrf" },
    body: method === "GET" || method === "DELETE" ? undefined : "{}",
  })
  return (handler as Handler)({ request, params } as never)
}

async function outcome(response: Response): Promise<{ status: number; code: string | undefined; error: string }> {
  const body = (await response.json()) as { error: { code: string; message: string } }
  return { status: response.status, code: body.error.code, error: body.error.message }
}

const HOST_ID = "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e"

describe("bot host routes without the Enterprise bot console", () => {
  beforeEach(() => {
    state.authenticated = true
    state.licensed = true
    state.features = []
  })

  test("admin routes answer 403 license_required when licensed but the package is absent", async () => {
    const responses = [
      await call(hosts.GET, "/api/v1/bot-hosts"),
      await call(hosts.POST, "/api/v1/bot-hosts", "POST"),
      await call(host.GET, `/api/v1/bot-hosts/${HOST_ID}`, "GET", { id: HOST_ID }),
      await call(suspend.POST, `/api/v1/bot-hosts/${HOST_ID}/suspension`, "POST", { id: HOST_ID }),
      await call(settings.PATCH, "/api/v1/bot-host-settings", "PATCH"),
      await call(discordLinks.GET, "/api/v1/bot-host-discord-links"),
    ]
    for (const response of responses) {
      const result = await outcome(response)
      expect({ status: result.status, code: result.code }).toEqual({
        status: 403,
        code: "license_required",
      })
      expect(result.error).not.toContain("bot-console")
    }
    expect(state.features.every((feature) => feature === "botHosts")).toBe(true)
  })

  test("admin routes answer the licence 403 without the botHosts licence", async () => {
    state.licensed = false
    for (const response of [
      await call(hosts.GET, "/api/v1/bot-hosts"),
      await call(hosts.POST, "/api/v1/bot-hosts", "POST"),
    ]) {
      expect(await outcome(response)).toEqual({ status: 403, code: "license_required", error: LICENCE_MESSAGE })
    }
    expect(state.features).toEqual(["botHosts", "botHosts"])
  })

  test("authentication is checked before the licence and the edition", async () => {
    state.authenticated = false
    state.licensed = false
    expect((await call(hosts.GET, "/api/v1/bot-hosts")).status).toBe(401)
    expect(state.features).toEqual([])
  })

  test("account routes keep the licence check and fail closed without the package", async () => {
    expect((await outcome(await call(discordLink.GET, "/api/v1/me/discord-link"))).code).toBe("license_required")
    state.licensed = false
    expect(await outcome(await call(discordConnect.POST, "/api/v1/me/discord-link/authorizations", "POST"))).toEqual({
      status: 403,
      code: "license_required",
      error: LICENCE_MESSAGE,
    })
  })

  test("bot host agent routes fail closed without the package", async () => {
    for (const response of [
      await call(lease.POST, "/api/v1/device/bot-host/lease", "POST"),
      await call(lease.DELETE, "/api/v1/device/bot-host/lease?epoch=7", "DELETE"),
      await call(leaseRenewals.POST, "/api/v1/device/bot-host/lease/renewals", "POST"),
      await call(turnConfig.GET, "/api/v1/device/bot-host/turn-config"),
    ]) {
      expect(await outcome(response)).toMatchObject({ status: 403, code: "license_required" })
    }
  })
})
