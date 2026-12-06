import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

const TENANT = "aaaaaaaa-0000-4000-8000-0000000000aa"
const TOKEN = { payload: "p", signature: "s", kid: "k" }

type State = {
  licensed: boolean
  revision: string
  failRead: boolean
}

const state: State = { licensed: true, revision: "revision-1", failRead: false }
const asked: { tenantId: string; revision: string }[] = []
const forgotten: string[] = []

mock.module("#lib/server/license-enforcement.ts", () => ({
  getEffectiveLicenseState: async (tenantId: string) => {
    if (state.failRead) throw new Error("licence store unavailable")
    return {
      license: {
        tier: "enterprise",
        status: state.licensed ? "active" : "suspended",
        enforced: false,
        licensed: state.licensed,
        lastCheckAt: null,
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
        gracePeriodUntil: null,
      },
      revision: `${tenantId}:${state.revision}`,
    }
  },
}))

mock.module("#lib/server/entitlement-token-cache.ts", () => ({
  getEntitlementTokenForGateway: async (tenantId: string, revision: string) => {
    asked.push({ tenantId, revision })
    return TOKEN
  },
  forgetEntitlementToken: (tenantId: string) => {
    forgotten.push(tenantId)
  },
}))

const { loadInternalLicenseEntitlement } = await import("./internal-license-entitlement")

beforeEach(() => {
  state.licensed = true
  state.revision = "revision-1"
  state.failRead = false
  asked.length = 0
  forgotten.length = 0
})

afterAll(() => {
  mock.restore()
})

describe("loadInternalLicenseEntitlement", () => {
  it("asks the token cache for the token of the licence revision stored now", async () => {
    const entitlement = await loadInternalLicenseEntitlement(TENANT)
    expect(entitlement.entitlementToken).toEqual(TOKEN)
    state.revision = "revision-2"
    await loadInternalLicenseEntitlement(TENANT)
    expect(asked).toEqual([
      { tenantId: TENANT, revision: `${TENANT}:revision-1` },
      { tenantId: TENANT, revision: `${TENANT}:revision-2` },
    ])
  })

  it("serves no token for a licence that is not usable, and forgets the cached one", async () => {
    state.licensed = false
    const entitlement = await loadInternalLicenseEntitlement(TENANT)
    expect(entitlement.licensed).toBe(false)
    expect(entitlement.entitlementToken).toBeNull()
    expect(asked).toEqual([])
    expect(forgotten).toEqual([TENANT])
  })

  it("serves nothing when the stored licence cannot be read", async () => {
    state.failRead = true
    await expect(loadInternalLicenseEntitlement(TENANT)).rejects.toThrow()
    expect(asked).toEqual([])
  })
})
