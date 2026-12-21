import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualRuntimeEnv from "#runtime-env"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"

let callerSuspendedAt: Date | null = null
let presentedClient = "ellmgate-tui"
const denials: number[] = []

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
  resolveAuthMode: () => "local",
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))
mock.module("./principal-subject", () => ({
  resolveIdpSubjectForPrincipal: async () => null,
  resolveCallerPrincipal: async () => ({ subjectId: null, isOwner: false }),
}))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    verifyAccessToken: async () => ({
      tid: TENANT_ID,
      sub: USER_ID,
      email: "member@example.test",
      groups: [],
      clientId: presentedClient,
      cv: 0,
    }),
  },
}))
mock.module("./license-enforcement", () => ({
  getEffectiveLicense: async () => ({ tier: "community" }),
}))
mock.module("./agent-caller", () => ({
  findAgentCallerUser: async () => ({
    id: USER_ID,
    email: "member@example.test",
    displayName: "Member",
    suspendedAt: callerSuspendedAt,
  }),
}))

mock.module("./credential-state-store", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))

const { requireAuth, DefinitiveAuthRefusal } = await import("./auth")

function bearerRequest(): Request {
  return new Request("https://console.example.test/api/v1/users", {
    headers: { Authorization: "Bearer test-token" },
  })
}

describe("bearer authentication and account suspension", () => {
  beforeEach(() => {
    callerSuspendedAt = null
    presentedClient = "ellmgate-tui"
    denials.length = 0
  })

  test("an active user's bearer token authenticates", async () => {
    const context = await requireAuth(bearerRequest())
    expect(context.userId).toBe(USER_ID)
    expect(context.tenantId).toBe(TENANT_ID)
  })

  test("a suspended user's bearer token is refused with account_suspended on every agent route", async () => {
    callerSuspendedAt = new Date("2026-10-07T00:00:00.000Z")
    const error = await requireAuth(bearerRequest()).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toMatchObject({ status: 403, code: "account_suspended" })
    expect(denials).toEqual([403])
  })

  test("a suspension refusal names the verified tenant and subject as a definitive signal", async () => {
    callerSuspendedAt = new Date("2026-10-07T00:00:00.000Z")
    const error = await requireAuth(bearerRequest()).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DefinitiveAuthRefusal)
    expect(error).toMatchObject({ tenantId: TENANT_ID, subject: USER_ID, status: 403 })
  })

  test("a verified downstream token for a client that is no longer valid is a definitive 401", async () => {
    presentedClient = "retired-client"
    const error = await requireAuth(bearerRequest()).then(
      () => null,
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(DefinitiveAuthRefusal)
    expect(error).toMatchObject({ status: 401, tenantId: TENANT_ID, subject: USER_ID })
  })
})
