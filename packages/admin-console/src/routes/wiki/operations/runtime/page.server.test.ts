import { beforeEach, describe, expect, it, mock } from "bun:test"
import { isActionFailure, isHttpError } from "@sveltejs/kit"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import type { HiveMindActionEvent } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { CrossSiteRequestPolicy } from "#lib/server/cross-site-request-policy.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-4000-8000-00000000000f"

const state: {
  authenticated: boolean
  editionInstalled: boolean
  licensed: boolean
  calls: { fields: Record<string, string> }[]
} = { authenticated: true, editionInstalled: true, licensed: true, calls: [] }

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "user-1", email: "user@example.test", roles: [], session: null }
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async () => {
    if (!state.licensed) throw new ApiError(403, featureAccessMessage("needs_enterprise") ?? "", "license_required")
    return { features: {} }
  },
}))

async function setParticipation(event: HiveMindActionEvent) {
  const fields = Object.fromEntries(
    [...(await event.request.formData()).entries()].map(([key, value]) => [key, String(value)]),
  )
  state.calls.push({ fields })
  if (fields.participationMode !== "enabled" && fields.participationMode !== "mandatory") {
    return { kind: "failure" as const, status: 400, data: { error: "Invalid HiveMind participation mode" } }
  }
  return { kind: "success" as const, data: { success: true as const } }
}

mock.module("#lib/server/enterprise-loader.ts", () => ({
  LICENSE_REQUIRED_CODE: "license_required",
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadHiveMindConsole: async () => {
    if (!state.editionInstalled) throw new EnterpriseEditionRequired()
    return { wiki: { operations: { actions: { setParticipation } } } }
  },
}))

const { actions } = await import("./+page.server")

function event(fields: Record<string, string>) {
  const url = new URL("http://localhost/wiki/operations/runtime?/setParticipation")
  return {
    url,
    params: {},
    request: new Request(url, { method: "POST", body: new URLSearchParams(fields) }),
  }
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  )
}

function runSetParticipation(fields: Record<string, string>): Promise<unknown> {
  return actions.setParticipation(event(fields) as never)
}

beforeEach(() => {
  state.authenticated = true
  state.editionInstalled = true
  state.licensed = true
  state.calls = []
})

describe("Runtime page setParticipation action", () => {
  it("is exposed beside the existing Runtime actions", () => {
    expect(Object.keys(actions).sort()).toEqual(["setGraph", "setMode", "setParticipation"])
  })

  it("refuses a cross-site form POST as CSRF and admits a same-origin one", () => {
    const base = {
      method: "POST",
      pathname: "/wiki/operations/runtime",
      origin: null,
      selfOrigins: ["https://console.example.test"],
      hasConsoleCookie: true,
    }
    expect(CrossSiteRequestPolicy.decide({ ...base, secFetchSite: "cross-site" })).toEqual({
      kind: "refuse",
      reason: "cross_site",
    })
    expect(
      CrossSiteRequestPolicy.decide({ ...base, secFetchSite: null, origin: "https://attacker.example" }),
    ).toEqual({ kind: "refuse", reason: "foreign_origin" })
    expect(CrossSiteRequestPolicy.decide({ ...base, secFetchSite: null })).toEqual({
      kind: "refuse",
      reason: "no_origin_evidence",
    })
    expect(CrossSiteRequestPolicy.decide({ ...base, secFetchSite: "same-origin" })).toEqual({ kind: "allow" })
  })

  it("refuses an unauthenticated caller with 401 before the HiveMind module runs", async () => {
    state.authenticated = false
    const error = await caught(() => runSetParticipation({ participationMode: "mandatory" }))
    expect(isHttpError(error, 401)).toBe(true)
    expect(state.calls).toEqual([])
  })

  it("refuses a deployment without the hiveMind licence with 403 license_required", async () => {
    state.licensed = false
    const error = await caught(() => runSetParticipation({ participationMode: "mandatory" }))
    expect(isHttpError(error, 403)).toBe(true)
    if (isHttpError(error)) expect(error.body.code).toBe("license_required")
    expect(state.calls).toEqual([])
  })

  it("refuses a Community build without the Enterprise package with 403 license_required", async () => {
    state.editionInstalled = false
    const error = await caught(() => runSetParticipation({ participationMode: "mandatory" }))
    expect(isHttpError(error, 403)).toBe(true)
    if (isHttpError(error)) expect(error.body.code).toBe("license_required")
  })

  it("returns the module's 400 for invalid input as an action failure", async () => {
    const result = await runSetParticipation({ participationMode: "shadow" })
    expect(isActionFailure(result)).toBe(true)
    if (isActionFailure(result)) expect(result.status).toBe(400)
  })

  it("passes a foreign-tenant negative control field to the module untouched, which owns the refusal", async () => {
    await runSetParticipation({ participationMode: "mandatory", tenantId: FOREIGN_TENANT })
    expect(state.calls).toEqual([{ fields: { participationMode: "mandatory", tenantId: FOREIGN_TENANT } }])
  })

  it("returns the module's success data", async () => {
    expect(await runSetParticipation({ participationMode: "mandatory" })).toEqual({ success: true })
  })
})
