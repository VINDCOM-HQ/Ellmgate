import { beforeEach, describe, expect, mock, test } from "bun:test"
import * as actualRuntimeEnv from "#runtime-env"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const TENANT_ID = "a0000000-0000-1000-8000-000000000001"
const USER_ID = "d0000000-0000-1000-8000-000000000004"
const LOCAL_SUBJECT = "local:member@example.test"

let storedSubject: string | null = LOCAL_SUBJECT
let storedOwner = false
let tokenGroups: string[] = []
const lookups: Array<{ tenantId: string; principalId: string | null | undefined }> = []

mock.module("#runtime-env", () => ({
  ...actualRuntimeEnv,
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.example.test" }),
}))
mock.module("./audit", () => ({
  auditLogAccessDenial: async () => {},
}))
mock.module("./auth-mode", () => ({
  resolveAuthMode: () => "local",
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    verifyAccessToken: async () => ({
      tid: TENANT_ID,
      sub: USER_ID,
      email: "member@example.test",
      groups: tokenGroups,
      clientId: "ellmgate-tui",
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
    suspendedAt: null,
  }),
}))
mock.module("./credential-state-store", () => ({
  CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
}))
mock.module("./principal-subject", () => ({
  resolveIdpSubjectForPrincipal: async (tenantId: string, principalId: string | null | undefined) => {
    lookups.push({ tenantId, principalId })
    return storedSubject
  },
  resolveCallerPrincipal: async (tenantId: string, principalId: string | null | undefined) => {
    lookups.push({ tenantId, principalId })
    return { subjectId: storedSubject, isOwner: storedOwner }
  },
}))

const { requireAuth, roleSubjectOf } = await import("./auth")

function bearerRequest(): Request {
  return new Request("https://console.example.test/api/v1/device/config", {
    headers: { Authorization: "Bearer test-token" },
  })
}

describe("role subject for a Community agent bearer token", () => {
  beforeEach(() => {
    storedSubject = LOCAL_SUBJECT
    storedOwner = false
    tokenGroups = []
    lookups.length = 0
  })

  test("a console-issued token naming the owner group gives a non-owner no owner group", async () => {
    tokenGroups = [ReservedGroups.LOCAL_ADMIN_GROUP, " Local_Admin_Group ", "eng"]
    const context = await requireAuth(bearerRequest())
    expect(context.roles).toEqual(["eng"])
  })

  test("the owner's roles carry the owner group from the owner flag, with or without it in the token", async () => {
    storedOwner = true
    expect((await requireAuth(bearerRequest())).roles).toEqual([ReservedGroups.LOCAL_ADMIN_GROUP])
    tokenGroups = [ReservedGroups.LOCAL_ADMIN_GROUP]
    expect((await requireAuth(bearerRequest())).roles).toEqual([ReservedGroups.LOCAL_ADMIN_GROUP])
  })

  test("the token's user id is mapped to the stored subject that role assignments use", async () => {
    const context = await requireAuth(bearerRequest())
    expect(context.userId).toBe(USER_ID)
    expect(context.roleSubjectId).toBe(LOCAL_SUBJECT)
    expect(roleSubjectOf(context)).toBe(LOCAL_SUBJECT)
  })

  test("the lookup is scoped to the verified tenant and the token's own principal", async () => {
    await requireAuth(bearerRequest())
    expect(lookups).toEqual([{ tenantId: TENANT_ID, principalId: USER_ID }])
  })

  test("an unresolvable principal falls back to the token subject and gains no assignments", async () => {
    storedSubject = null
    const context = await requireAuth(bearerRequest())
    expect(context.roleSubjectId).toBeUndefined()
    expect(roleSubjectOf(context)).toBe(USER_ID)
  })
})

describe("roleSubjectOf", () => {
  test("a context without a mapped subject matches roles by its own user id", () => {
    expect(roleSubjectOf({ userId: "00u1a2b3c4d5e6f7g8h9" })).toBe("00u1a2b3c4d5e6f7g8h9")
  })

  test("a mapped subject wins over the user id", () => {
    expect(roleSubjectOf({ userId: USER_ID, roleSubjectId: LOCAL_SUBJECT })).toBe(LOCAL_SUBJECT)
  })
})
