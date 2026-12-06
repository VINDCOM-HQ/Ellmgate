import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { enterpriseErrorView } from "#lib/enterprise-ui/error-view.ts"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"

type AuthOutcome = "ok" | "unauthenticated" | "suspended" | "password_change"

const state: { auth: AuthOutcome; wiki: boolean; edition: boolean; sessionReads: number } = {
  auth: "ok",
  wiki: true,
  edition: true,
  sessionReads: 0,
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (state.auth === "unauthenticated") throw new ApiError(401, "Session expired or invalid")
    if (state.auth === "suspended") {
      throw new ApiError(403, "Your account has been suspended by your organisation.", "account_suspended")
    }
    if (state.auth === "password_change") {
      throw new ApiError(403, "Change your password to continue.", "password_change_required")
    }
    return { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    get: async () => {
      state.sessionReads += 1
      return null
    },
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({
    features: {},
    featureAccess: { hiveMind: state.wiki ? "available" : "needs_enterprise" },
  }),
}))

mock.module("#lib/server/wiki-entitlement.ts", () => ({
  WIKI_ENTITLEMENT_DENY_MESSAGE: "Enterprise licence with the HiveMind Wiki entitlement is required",
  WIKI_FEATURE: "hiveMind",
  WIKI_FEATURE_LABEL: "HiveMind Wiki",
  wikiFeatureAllowed: () => state.wiki,
}))

mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))

mock.module("#lib/server/wiki-route.ts", () => ({
  loadWikiHiveMind: async () => {
    if (!state.edition) {
      const { error } = await import("@sveltejs/kit")
      error(403, { message: "Enterprise Edition is required.", code: "license_required" })
    }
    return { courier: { isConfigured: () => true } }
  },
}))

const { load } = await import("./+layout.server")

function event() {
  const url = new URL("http://localhost/wiki/overview?tab=1")
  return { request: new Request(url), url, cookies: { get: () => "session-id" } }
}

async function outcome(): Promise<unknown> {
  return (load as unknown as (e: ReturnType<typeof event>) => Promise<unknown>)(event()).then(
    (value) => value,
    (error: unknown) => error,
  )
}

beforeEach(() => {
  state.auth = "ok"
  state.wiki = true
  state.edition = true
  state.sessionReads = 0
})

describe("/wiki layout", () => {
  it("authenticates through requireAuth, never a raw session read", async () => {
    expect(await outcome()).toEqual({
      tenantId: TENANT,
      isAdmin: true,
      hiveMindEntitled: true,
      courierConfigured: true,
    })
    expect(state.sessionReads).toBe(0)
  })

  it("redirects an unauthenticated visitor to sign in with a return address", async () => {
    state.auth = "unauthenticated"
    const denied = await outcome()
    expect(isRedirect(denied)).toBe(true)
    if (!isRedirect(denied)) return
    expect(denied.location).toBe(`/login?returnUrl=${encodeURIComponent("/wiki/overview?tab=1")}`)
  })

  it("refuses a suspended user", async () => {
    state.auth = "suspended"
    const denied = await outcome()
    expect(isHttpError(denied, 403)).toBe(true)
    if (!isHttpError(denied)) return
    expect(denied.body.code).toBe("account_suspended")
  })

  it("refuses a user who must change their password first", async () => {
    state.auth = "password_change"
    expect(isHttpError(await outcome(), 403)).toBe(true)
  })

  it("answers 403 license_required on a Community install", async () => {
    state.edition = false
    const denied = await outcome()
    expect(isHttpError(denied, 403)).toBe(true)
    if (!isHttpError(denied)) return
    expect(denied.body.code).toBe("license_required")
  })

  it("answers the canonical licence refusal without the HiveMind Wiki licence", async () => {
    state.wiki = false
    const denied = await outcome()
    expect(isHttpError(denied, 403)).toBe(true)
    if (!isHttpError(denied)) return
    expect(denied.body).toMatchObject({
      message: featureAccessMessage("needs_enterprise") ?? "",
      code: "license_required",
      requirement: "feature",
      access: "needs_enterprise",
      featureLabel: "HiveMind Wiki",
    })
    expect(enterpriseErrorView(403, denied.body)).toEqual({
      kind: "licence",
      access: "needs_enterprise",
      featureLabel: "HiveMind Wiki",
    })
  })

  it("refuses the edition before the licence when the package is absent", async () => {
    state.wiki = false
    state.edition = false
    const denied = await outcome()
    expect(isHttpError(denied, 403)).toBe(true)
    if (!isHttpError(denied)) return
    expect(denied.body.code).toBe("license_required")
    expect(denied.body.message).toBe("Enterprise Edition is required.")
  })
})

afterAll(() => {
  mock.restore()
})
