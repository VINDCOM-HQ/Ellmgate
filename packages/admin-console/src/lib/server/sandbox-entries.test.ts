import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"

let policyRows: Array<Record<string, unknown>>

mock.module("#db", () => ({
  db: () => ({
    select: (projection?: unknown) => ({
      from: () => ({
        where: () => {
          const result =
            projection && typeof projection === "object" && "hostname" in projection
              ? Promise.resolve([] as Array<{ hostname: string }>)
              : Promise.resolve(policyRows)
          return { catch: (fallback: (e: unknown) => unknown) => result.catch(fallback) }
        },
      }),
    }),
  }),
}))

const { buildSandboxEntriesForAgent } = await import("./sandbox-entries")

function policyRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "p1",
    tenantId: TENANT,
    scope: "user",
    scopeId: "local:admin@example.test",
    mode: "strict",
    allowNetwork: false,
    allowHosts: [],
    allowPaths: [],
    ...overrides,
  }
}

describe("buildSandboxEntriesForAgent", () => {
  beforeEach(() => {
    policyRows = []
  })

  it("matches a user-scoped policy via the caller's stable idpUserId", async () => {
    policyRows = [policyRow({ scopeId: "local:admin@example.test" })]
    const entries = await buildSandboxEntriesForAgent({
      tenantId: TENANT,
      userId: "current-db-row-id",
      idpUserId: "local:admin@example.test",
      matchedRoleIds: [],
    })
    expect(entries).toHaveLength(1)
    expect(entries[0]?.spec.mode).toBe("strict")
  })

  it("does not match when the policy's scopeId no longer corresponds to anyone -- an orphaned reference from a re-created account must not silently apply to a different current user", async () => {
    policyRows = [policyRow({ scopeId: "e89ba947-01d5-4efe-8b50-64c83b3f0da4" })]
    const entriesForAdmin = await buildSandboxEntriesForAgent({
      tenantId: TENANT,
      userId: "a0ebaca1-a65d-494f-8e7a-caceef6a38f1",
      idpUserId: "local:admin@example.test",
      matchedRoleIds: [],
    })
    const entriesForBob = await buildSandboxEntriesForAgent({
      tenantId: TENANT,
      userId: "160f54f0-4251-486e-88fc-9b415a563f1f",
      idpUserId: "local:bob@example.test",
      matchedRoleIds: [],
    })
    expect(entriesForAdmin).toHaveLength(0)
    expect(entriesForBob).toHaveLength(0)
  })

  it("still matches via the raw user.id for a legacy policy that predates the idpUserId convention", async () => {
    policyRows = [policyRow({ scopeId: "a0ebaca1-a65d-494f-8e7a-caceef6a38f1" })]
    const entries = await buildSandboxEntriesForAgent({
      tenantId: TENANT,
      userId: "a0ebaca1-a65d-494f-8e7a-caceef6a38f1",
      idpUserId: "local:admin@example.test",
      matchedRoleIds: [],
    })
    expect(entries).toHaveLength(1)
  })
})
