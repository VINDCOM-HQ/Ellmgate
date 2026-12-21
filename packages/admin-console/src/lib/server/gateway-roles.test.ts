import { describe, it, expect, mock, afterAll } from "bun:test"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({}),
}))

let liveTenantRoleRows: { id: string }[] = []

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => {
          const builder = {
            limit: () => builder,
            then: (resolve: (rows: { id: string }[]) => unknown) => Promise.resolve(resolve(liveTenantRoleRows)),
          }
          return builder
        },
      }),
    }),
  }),
}))

type ActingPersonReply = { kind: "person"; roleIds: string[] } | { kind: "integration" } | { kind: "unavailable" }

let actingPersonReply: ActingPersonReply = { kind: "integration" }
const actingPersonCalls: string[] = []

mock.module("./integration-key-budget-roles", () => ({
  actingPerson: async (_tenantId: string, userId: string) => {
    actingPersonCalls.push(userId)
    return actingPersonReply
  },
}))

const {
  parseActingRoleIdsHeader,
  parseGroupsHeader,
  parsePrincipalHeader,
  resolveEffectiveRoleIds,
  withActingPersonRoles,
} = await import("./gateway-roles")

async function callerRoleSets(actingRoleIds: readonly string[], principalId: string | null) {
  const effectiveRoleIds = await resolveEffectiveRoleIds("tenant-1", [], actingRoleIds, principalId)
  return withActingPersonRoles("tenant-1", effectiveRoleIds, actingRoleIds, principalId)
}

const PERSON = "d1000000-0000-4000-8000-0000000000c1"

async function refusalOf(pending: Promise<unknown>): Promise<{ status?: number; code?: string }> {
  try {
    await pending
    return {}
  } catch (error) {
    const failed = error as { status?: number; code?: string }
    return { status: failed.status, code: failed.code }
  }
}

describe("gateway-roles", () => {
  it("parseActingRoleIdsHeader splits comma-separated UUIDs", () => {
    const ids = parseActingRoleIdsHeader("a1111111-1111-4111-8111-111111111111, b2222222-2222-4222-8222-222222222222")
    expect(ids).toEqual(["a1111111-1111-4111-8111-111111111111", "b2222222-2222-4222-8222-222222222222"])
  })

  it("parseActingRoleIdsHeader returns empty for missing header", () => {
    expect(parseActingRoleIdsHeader(null)).toEqual([])
  })

  it("rejects an oversized acting-role list instead of dropping its last role", () => {
    const roles = Array.from({ length: 51 }, () => crypto.randomUUID())
    expect(parseActingRoleIdsHeader(roles.slice(0, 50).join(","))).toEqual(roles.slice(0, 50))
    expect(() => parseActingRoleIdsHeader(roles.join(","))).toThrow(
      expect.objectContaining({
        status: 400,
        code: "invalid_request",
        details: { issues: [{ path: "roleIds", message: "Invalid acting roles" }] },
      }),
    )
  })

  it("parseGroupsHeader caps group count", () => {
    const groups = Array.from({ length: 300 }, (_, i) => `group-${i}`)
    const parsed = parseGroupsHeader(groups.join(","))
    expect(parsed.length).toBe(200)
  })

  it("resolveEffectiveRoleIds prefers acting role ids over groups when the role still exists", async () => {
    liveTenantRoleRows = [{ id: "role-explicit" }]
    const roleIds = await resolveEffectiveRoleIds("tenant-1", ["group-a", "group-b"], ["role-explicit"])
    expect(roleIds).toEqual(["role-explicit"])
  })

  it("resolveEffectiveRoleIds drops an acting role id that no longer exists in the tenant", async () => {
    liveTenantRoleRows = []
    const roleIds = await resolveEffectiveRoleIds("tenant-1", ["group-a"], ["role-deleted"])
    expect(roleIds).toEqual([])
  })

  it("withActingPersonRoles judges a key that acts for a person on the key's roles and the person's roles", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonReply = { kind: "person", roleIds: ["role-person"] }
    const sets = await callerRoleSets(["role-key"], PERSON)
    expect(sets).toEqual([["role-key"], ["role-person"]])
  })

  it("withActingPersonRoles refuses a key whose acting person is disabled or deleted", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonReply = { kind: "unavailable" }
    expect(await refusalOf(callerRoleSets(["role-key"], PERSON))).toEqual({
      status: 403,
      code: "user_disabled",
    })
  })

  it("withActingPersonRoles keeps the key's roles alone for an integration principal that acts for no person", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonReply = { kind: "integration" }
    expect(await callerRoleSets(["role-key"], PERSON)).toEqual([["role-key"]])
  })

  it("withActingPersonRoles keeps the key's roles alone when no principal is named", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonCalls.length = 0
    expect(await callerRoleSets(["role-key"], null)).toEqual([["role-key"]])
    expect(actingPersonCalls).toEqual([])
  })

  it("withActingPersonRoles judges a signed-in person on their own role set alone", async () => {
    actingPersonCalls.length = 0
    expect(await withActingPersonRoles("tenant-1", ["role-person"], [], PERSON)).toEqual([["role-person"]])
    expect(actingPersonCalls).toEqual([])
  })

  it("resolveEffectiveRoleIds refuses a key whose acting person is disabled or deleted", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonReply = { kind: "unavailable" }
    expect(await refusalOf(resolveEffectiveRoleIds("tenant-1", [], ["role-key"], PERSON))).toEqual({
      status: 403,
      code: "user_disabled",
    })
  })

  it("resolveEffectiveRoleIds keeps the key's roles for an integration principal", async () => {
    liveTenantRoleRows = [{ id: "role-key" }]
    actingPersonReply = { kind: "integration" }
    expect(await resolveEffectiveRoleIds("tenant-1", [], ["role-key"], PERSON)).toEqual(["role-key"])
  })

  it("parsePrincipalHeader rejects blank, oversized and injected principals", () => {
    expect(parsePrincipalHeader(null)).toBeNull()
    expect(parsePrincipalHeader("   ")).toBeNull()
    expect(parsePrincipalHeader("a".repeat(513))).toBeNull()
    expect(parsePrincipalHeader("subject\r\nx-admin: true")).toBeNull()
    expect(parsePrincipalHeader("subject with space")).toBeNull()
    expect(parsePrincipalHeader(" e0d34cf7-0000-4000-8000-000000000001 ")).toBe("e0d34cf7-0000-4000-8000-000000000001")
  })

  it("parsePrincipalHeader rejects an IdP subject, which lives in the other key space", () => {
    expect(parsePrincipalHeader("00u1a2b3c4d5e6f7g8h9")).toBeNull()
    expect(parsePrincipalHeader("auth0|65f1a2b3c4d5e6f7a8b9c0d1")).toBeNull()
    expect(parsePrincipalHeader("local:owner@ellmgate.invalid")).toBeNull()
    expect(parsePrincipalHeader("104857362910485736291")).toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})
