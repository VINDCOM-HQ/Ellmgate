import { describe, expect, test, mock, beforeEach, afterAll } from "bun:test"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const DEPLOYMENT_TENANT = "a0000000-0000-1000-8000-000000000001"
const USER_UUID = "d0000000-0000-1000-8000-000000000004"
const USERNAME_HASH = "9f".repeat(32)

let deploymentTenant: string | undefined = DEPLOYMENT_TENANT
let insertFails = false
let sampleRecords = true
let sampleThrows = false
const inserted: Array<Record<string, unknown>> = []
const sampled: Array<Record<string, unknown>> = []
const errors: Array<{ message: string; context: Record<string, unknown> }> = []
const warnings: Array<{ message: string; context: Record<string, unknown> }> = []

mock.module("./audit", () => ({
  auditLogAccessDenial: async () => undefined,
  resolveDeploymentTenantId: async () => deploymentTenant,
}))

mock.module("./audit-auth-failure-sampling", () => ({
  recordUnauthenticatedFailure: async (input: Record<string, unknown>) => {
    if (sampleThrows) throw new Error("window table unavailable")
    sampled.push(input)
    return { record: sampleRecords, attempts: 1 }
  },
}))

mock.module("./server-logger", () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string, context: Record<string, unknown>) => warnings.push({ message, context }),
    error: (message: string, context: Record<string, unknown>) => errors.push({ message, context }),
  },
}))

mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        if (insertFails) throw new Error("insert into audit_trail failed: owner@example.com")
        inserted.push(row)
      },
    }),
  }),
}))

const { auditAuthEvent } = await import("./auth")

beforeEach(() => {
  deploymentTenant = DEPLOYMENT_TENANT
  insertFails = false
  sampleRecords = true
  sampleThrows = false
  inserted.length = 0
  sampled.length = 0
  errors.length = 0
  warnings.length = 0
})

describe("auditAuthEvent for failed sign-ins", () => {
  test("a failure without a tenant is written against the deployment tenant with hashed username and address", async () => {
    await auditAuthEvent("auth_failure", {
      reason: "invalid_credentials",
      ip: "198.51.100.4",
      usernameHash: USERNAME_HASH,
      path: "/api/v1/browser-sessions",
    })
    expect(inserted).toHaveLength(1)
    const row = inserted[0] ?? {}
    expect(row).toMatchObject({
      tenantId: DEPLOYMENT_TENANT,
      action: "auth_failure",
      resource: "auth",
      ipAddress: "198.51.100.4",
    })
    const details = row.details as Record<string, unknown>
    expect(details).toMatchObject({
      reason: "invalid_credentials",
      usernameHash: USERNAME_HASH,
      path: "/api/v1/browser-sessions",
    })
    expect(typeof details.at).toBe("string")
    expect(Number.isNaN(Date.parse(String(details.at)))).toBe(false)
  })

  test("anonymous failures go through the flood sampler and are dropped when it says so", async () => {
    sampleRecords = false
    await auditAuthEvent("auth_failure", {
      reason: "invalid_credentials",
      ip: "198.51.100.4",
      path: "/api/v1/browser-sessions",
    })
    expect(sampled).toEqual([{ tenantId: DEPLOYMENT_TENANT, ip: "198.51.100.4", pathname: "/api/v1/browser-sessions" }])
    expect(inserted).toEqual([])
  })

  test("an account lock is always recorded, whatever the sampler says", async () => {
    sampleRecords = false
    await auditAuthEvent("auth_failure", { reason: "account_locked", ip: "198.51.100.4", usernameHash: USERNAME_HASH })
    expect(sampled).toEqual([])
    expect(inserted).toHaveLength(1)
  })

  test("an anonymous app sign-in failure is its own event and goes through the flood sampler", async () => {
    sampleRecords = false
    await auditAuthEvent("local.app_sign_in", {
      reason: "invalid_credentials",
      ip: "198.51.100.4",
      usernameHash: USERNAME_HASH,
      path: "/api/oidc/authorize-challenge",
    })
    expect(sampled).toEqual([
      { tenantId: DEPLOYMENT_TENANT, ip: "198.51.100.4", pathname: "/api/oidc/authorize-challenge" },
    ])
    expect(inserted).toEqual([])
  })

  test("a successful app sign-in is recorded as local.app_sign_in against the user, never sampled", async () => {
    sampleRecords = false
    await auditAuthEvent("local.app_sign_in", {
      reason: "success",
      tenantId: DEPLOYMENT_TENANT,
      userId: USER_UUID,
      ip: "198.51.100.4",
    })
    expect(sampled).toEqual([])
    expect(inserted[0]).toMatchObject({ action: "local.app_sign_in", actorId: USER_UUID, resource: "auth" })
  })

  test("a token grant is recorded against the user with only the client and grant type, never sampled", async () => {
    sampleRecords = false
    await auditAuthEvent("oidc.token_grant", {
      tenantId: DEPLOYMENT_TENANT,
      userId: USER_UUID,
      clientId: "ellmgate-tui",
      grantType: "refresh_token",
    })
    expect(sampled).toEqual([])
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({
      action: "oidc.token_grant",
      actorId: USER_UUID,
      resource: "auth",
      ipAddress: "unknown",
    })
    const details = inserted[0]?.details as Record<string, unknown>
    const recorded = Object.entries(details).filter(([, value]) => value !== undefined)
    expect(recorded.map(([key]) => key).sort()).toEqual(["at", "clientId", "grantType"])
    expect(details).toMatchObject({ clientId: "ellmgate-tui", grantType: "refresh_token" })
  })

  test("an app sign-in account lock is always recorded", async () => {
    sampleRecords = false
    await auditAuthEvent("local.app_sign_in", {
      reason: "account_locked",
      ip: "198.51.100.4",
      usernameHash: USERNAME_HASH,
    })
    expect(sampled).toEqual([])
    expect(inserted).toHaveLength(1)
  })

  test("a sampler failure still records the event", async () => {
    sampleThrows = true
    await auditAuthEvent("auth_failure", { reason: "invalid_credentials", ip: "198.51.100.4" })
    expect(inserted).toHaveLength(1)
  })

  test("failures for a known user keep the user as actor and skip sampling", async () => {
    await auditAuthEvent("auth_failure", {
      reason: "temporary_password_expired",
      tenantId: DEPLOYMENT_TENANT,
      userId: USER_UUID,
      ip: "198.51.100.4",
    })
    expect(sampled).toEqual([])
    expect(inserted[0]).toMatchObject({ actorId: USER_UUID })
  })

  test("an insert failure is logged with logger.error and without secrets or personal data", async () => {
    insertFails = true
    await auditAuthEvent("auth_failure", {
      reason: "invalid_credentials",
      ip: "198.51.100.4",
      usernameHash: USERNAME_HASH,
      email: "owner@example.com",
    })
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toBe("auth event audit logging failed")
    const logged = JSON.stringify(errors[0]?.context)
    expect(logged).not.toContain("owner@example.com")
    expect(logged).not.toContain(USERNAME_HASH)
    expect(errors[0]?.context).toMatchObject({ event: "auth_failure", reason: "invalid_credentials" })
  })

  test("with no tenant yet the event is logged as a warning instead of being silently dropped", async () => {
    deploymentTenant = undefined
    await auditAuthEvent("auth_failure", { reason: "setup_code_invalid", ip: "198.51.100.4" })
    expect(inserted).toEqual([])
    expect(warnings.map((entry) => entry.message)).toContain("auth event not audited: no deployment tenant yet")
  })
})

afterAll(() => {
  mock.restore()
})
