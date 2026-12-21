import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualRuntimeEnv from "#runtime-env"
import { startTestClock } from "@vindcom/admin-console-core/clock.test-support"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"
const OTHER_USER_ID = "d0000000-0000-1000-8000-000000000005"
const IDP_SUBJECT = "idp-subject-1"

type State = { credentialVersion: number; tokensValidAfter: Date | null; enabled: boolean }

const states = new Map<string, State>()
const stateReads: { tenantId: string; subject: string }[] = []
const denials: number[] = []
const verifyInputs: Array<{ nowMs?: number }> = []
const env = { mode: "local" as "local" | "oidc", tokenSubject: USER_ID, idpGroups: [] as string[] }

mock.module("#runtime-env", () => ({
  ...actualRuntimeEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))
mock.module("./audit", () => ({
  auditLogAccessDenial: async (input: { status: number }) => {
    denials.push(input.status)
  },
}))
mock.module("./auth-mode", () => ({
  resolveAuthMode: () => env.mode,
  ssoEnvConfigured: () => env.mode === "oidc",
  assertLocalAuthAllowed: () => {},
}))
mock.module("./principal-subject", () => ({
  resolveIdpSubjectForPrincipal: async () => null,
  resolveCallerPrincipal: async () => ({ subjectId: null, isOwner: false }),
}))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    verifyAccessToken: async (token: string) => {
      const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString() || "{}")
      return {
        tid: TENANT_ID,
        sub: env.tokenSubject,
        email: "member@example.test",
        groups: [],
        clientId: "ellmgate-tui",
        cv: typeof payload.cv === "number" ? payload.cv : 0,
      }
    },
  },
}))
const actualEnterpriseLoader = await import("./enterprise-loader")
mock.module("./enterprise-loader", () => ({
  ...actualEnterpriseLoader,
  enterpriseScannersLoaded: () => false,
  getLoadedEnterpriseScanners: () => null,
  loadEnterpriseOidcLogin: async () => ({
    verifyBearer: async (input: { nowMs?: number }) => {
      verifyInputs.push(input)
      return {
        userId: IDP_SUBJECT,
        email: "sso@example.test",
        groups: [...env.idpGroups],
        tenantDirectoryId: "directory",
        clientId: "client",
        hasGroupOverage: false,
      }
    },
  }),
}))
mock.module("./tenant-cache", () => ({ TenantCache: { resolve: async () => TENANT_ID } }))
mock.module("./identity-provider-store", () => ({
  IdentityProviderStore: { ssoEnv: () => ({}), isConfigured: () => true },
}))
mock.module("./license-enforcement", () => ({
  getEffectiveLicense: async () => ({ tier: "community" }),
}))
mock.module("./agent-caller", () => ({
  findAgentCallerUser: async () => ({ id: USER_ID, email: "member@example.test", displayName: "M", suspendedAt: null }),
}))
mock.module("./credential-state-store", () => ({
  CredentialStateStore: {
    read: async (tenantId: string, subject: string) => {
      stateReads.push({ tenantId, subject })
      return states.get(`${tenantId}:${subject}`) ?? null
    },
  },
}))

const { requireAuth, DefinitiveAuthRefusal } = await import("./auth")

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function token(claims: Record<string, unknown>): string {
  return `${base64Url({ alg: "RS256" })}.${base64Url(claims)}.sig`
}

function bearerRequest(value: string): Request {
  return new Request("https://console.example.test/api/v1/device/config", {
    headers: { Authorization: `Bearer ${value}` },
  })
}

async function outcome(
  value: string,
): Promise<{ status: number; code?: string; userId?: string; definitive?: boolean }> {
  try {
    const context = await requireAuth(bearerRequest(value))
    return { status: 200, userId: context.userId }
  } catch (error) {
    const refusal = error as { status: number; code?: string }
    return { status: refusal.status, code: refusal.code, definitive: error instanceof DefinitiveAuthRefusal }
  }
}

const EPOCH = new Date("2026-10-22T05:00:01.000Z")
const EPOCH_SECONDS = EPOCH.getTime() / 1000

beforeEach(() => {
  states.clear()
  stateReads.length = 0
  denials.length = 0
  verifyInputs.length = 0
  env.mode = "local"
  env.tokenSubject = USER_ID
  env.idpGroups = []
})

describe("identity provider bearer groups", () => {
  test("a group named like the console owner group never reaches the caller's roles", async () => {
    env.mode = "oidc"
    env.idpGroups = ["ops", "local_admin_group", "LOCAL_ADMIN_GROUP", " local_admin_group "]
    states.set(`${TENANT_ID}:${IDP_SUBJECT}`, { credentialVersion: 1, tokensValidAfter: EPOCH, enabled: true })
    const context = await requireAuth(bearerRequest(token({ iat: EPOCH_SECONDS + 60 })))
    expect(context.roles).toEqual(["ops"])
  })
})

describe("console-issued bearer and the credential version", () => {
  test("a token stamped with the current version authenticates", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 2, tokensValidAfter: EPOCH, enabled: true })
    expect(await outcome(token({ iat: EPOCH_SECONDS - 600, cv: 2 }))).toMatchObject({ status: 200, userId: USER_ID })
  })

  test("a token stamped before a password change is refused even if issued after the epoch", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 3, tokensValidAfter: EPOCH, enabled: true })
    const result = await outcome(token({ iat: EPOCH_SECONDS + 5, cv: 2 }))
    expect(result).toMatchObject({ status: 401, code: "reauthentication_required", definitive: false })
    expect(denials).toEqual([401])
  })

  test("a token with no cv is version zero: accepted before any bump, refused after", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 0, tokensValidAfter: null, enabled: true })
    expect((await outcome(token({ iat: EPOCH_SECONDS }))).status).toBe(200)
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 1, tokensValidAfter: EPOCH, enabled: true })
    expect((await outcome(token({ iat: EPOCH_SECONDS + 5 }))).status).toBe(401)
  })

  test("another user's older token is unaffected", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 3, tokensValidAfter: EPOCH, enabled: true })
    states.set(`${TENANT_ID}:${OTHER_USER_ID}`, { credentialVersion: 0, tokensValidAfter: null, enabled: true })
    env.tokenSubject = OTHER_USER_ID
    expect(await outcome(token({ iat: EPOCH_SECONDS - 600 }))).toMatchObject({ status: 200, userId: OTHER_USER_ID })
  })

  test("a disabled user's token is refused without revoking device keys", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 0, tokensValidAfter: null, enabled: false })
    expect(await outcome(token({ iat: EPOCH_SECONDS }))).toMatchObject({
      status: 403,
      code: "account_disabled",
      definitive: false,
    })
  })

  test("a token whose user row no longer exists is refused in local mode", async () => {
    expect(await outcome(token({ iat: EPOCH_SECONDS, cv: 0 }))).toMatchObject({
      status: 401,
      code: "reauthentication_required",
    })
  })
})

describe("IdP-issued bearer and the epoch", () => {
  beforeEach(() => {
    env.mode = "oidc"
  })

  test("a disabled SSO user with a freshly issued IdP token is refused", async () => {
    states.set(`${TENANT_ID}:${IDP_SUBJECT}`, { credentialVersion: 1, tokensValidAfter: EPOCH, enabled: false })
    expect(await outcome(token({ iat: EPOCH_SECONDS + 60 }))).toMatchObject({ status: 403, code: "account_disabled" })
    expect(stateReads).toContainEqual({ tenantId: TENANT_ID, subject: IDP_SUBJECT })
  })

  test("an IdP token issued before the epoch second is refused; in or after it is accepted", async () => {
    states.set(`${TENANT_ID}:${IDP_SUBJECT}`, { credentialVersion: 1, tokensValidAfter: EPOCH, enabled: true })
    expect((await outcome(token({ iat: EPOCH_SECONDS - 1 }))).code).toBe("reauthentication_required")
    expect((await outcome(token({ iat: EPOCH_SECONDS }))).status).toBe(200)
  })

  test("an IdP user not yet provisioned is admitted for just-in-time provisioning", async () => {
    expect((await outcome(token({ iat: EPOCH_SECONDS }))).status).toBe(200)
  })
})

describe("the bearer scheme", () => {
  test("a lowercase scheme with extra whitespace authenticates like the canonical form", async () => {
    states.set(`${TENANT_ID}:${USER_ID}`, { credentialVersion: 0, tokensValidAfter: null, enabled: true })
    const value = token({ cv: 0 })
    const canonical = await outcome(value)
    const variant = await (async () => {
      try {
        const context = await requireAuth(
          new Request("https://console.example.test/api/v1/device/config", {
            headers: { Authorization: `bearer \t  ${value}` },
          }),
        )
        return { status: 200, userId: context.userId }
      } catch (error) {
        return { status: (error as { status: number }).status }
      }
    })()
    expect(canonical.status).toBe(200)
    expect(variant).toEqual({ status: 200, userId: canonical.userId })
  })
})

describe("external IdP bearer expiry and the console clock", () => {
  test("checks the IdP token against the console clock, so a moved clock expires it", async () => {
    env.mode = "oidc"
    const clock = startTestClock()
    const offset = 6 * 3_600_000
    clock.setOffset(offset)
    try {
      const before = Date.now()
      await outcome(token({ iat: EPOCH_SECONDS }))
      const after = Date.now()
      const passed = verifyInputs[0]?.nowMs ?? 0
      expect(passed).toBeGreaterThanOrEqual(before + offset)
      expect(passed).toBeLessThanOrEqual(after + offset)
    } finally {
      clock.restore()
    }
  })
})
