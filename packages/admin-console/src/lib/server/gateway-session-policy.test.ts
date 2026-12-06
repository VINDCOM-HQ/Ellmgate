import { beforeEach, describe, expect, mock, test } from "bun:test"
import type { GatewayIdentityProvider } from "./identity-provider-types"

type Row = {
  absoluteTimeoutHours?: number
  agentSessionAssuranceIssuers?: unknown
  agentSessionAssurancePinned?: boolean
  agentSessionAssurancePinnedIssuer?: string | null
}
let rows: Row[] = []
mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) }) }),
}))
const { readDeploymentSessionPolicy } = await import("./gateway-session-policy")

const ISSUER = "https://idp.example.com"
const IDP: GatewayIdentityProvider = {
  provider: "oidc",
  adminClientId: "console",
  agentClientIds: ["agent"],
  webuiClientId: null,
  additionalAudiences: [],
  tenantDirectoryId: "11111111-2222-4333-8444-555555555555",
  domain: null,
  discoveryUrl: `${ISSUER}/.well-known/openid-configuration`,
  claimUserId: null,
  enabled: true,
}

function observed(issuer: string, level: string): Row {
  return {
    absoluteTimeoutHours: 24,
    agentSessionAssuranceIssuers: { [issuer]: { level, pending: null, observedAt: 1 } },
    agentSessionAssurancePinned: false,
    agentSessionAssurancePinnedIssuer: null,
  }
}

describe("deployment agent session policy for the gateway", () => {
  beforeEach(() => {
    rows = [{ ...observed(ISSUER, "idp_auth_time"), absoluteTimeoutHours: 8 }]
  })
  test("reads the configured deployment tenant's absolute timeout", async () => {
    expect((await readDeploymentSessionPolicy(IDP)).absoluteTimeoutHours).toBe(8)
  })
  test("enforces the 24 hour default for a stored 0 so agent sessions always have an absolute timeout", async () => {
    rows = [{ ...observed(ISSUER, "engine_tracked"), absoluteTimeoutHours: 0 }]
    expect((await readDeploymentSessionPolicy(IDP)).absoluteTimeoutHours).toBe(24)
  })
  test("answers no timeout and no auth_time assurance before a deployment tenant is configured", async () => {
    rows = []
    expect(await readDeploymentSessionPolicy(IDP)).toEqual({ absoluteTimeoutHours: null, idpSuppliesAuthTime: false })
  })
  test("reports that the identity provider supplies auth_time only for its own idp_auth_time assurance", async () => {
    const cases: Array<[Row, boolean]> = [
      [observed(ISSUER, "idp_auth_time"), true],
      [observed(ISSUER, "engine_tracked"), false],
      [observed("local", "idp_auth_time"), false],
      [observed("https://previous-idp.example.com", "idp_auth_time"), false],
      [
        {
          ...observed(ISSUER, "engine_tracked"),
          agentSessionAssurancePinned: true,
          agentSessionAssurancePinnedIssuer: ISSUER,
        },
        true,
      ],
    ]
    for (const [row, expected] of cases) {
      rows = [row]
      expect((await readDeploymentSessionPolicy(IDP)).idpSuppliesAuthTime).toBe(expected)
    }
  })
  test("never requires auth_time without an identity provider", async () => {
    expect((await readDeploymentSessionPolicy(null)).idpSuppliesAuthTime).toBe(false)
  })
})
