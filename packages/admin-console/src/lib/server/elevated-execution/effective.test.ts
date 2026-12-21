import { beforeEach, describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualRoles from "#lib/server/subject-role-resolution.ts"
import * as actualClones from "#lib/server/enrollment/clone-detection.ts"

const HOME_USER = "b1000000-0000-4000-8000-0000000000a1"
const FOREIGN_USER = "b9000000-0000-4000-8000-0000000000f1"
const INTRUDER_USER = "b1000000-0000-4000-8000-0000000000a2"
const OWNER_USER = "b1000000-0000-4000-8000-0000000000a3"
const HOME_DEVICE = "d1000000-0000-4000-8000-0000000000a1"
const FOREIGN_DEVICE = "d9000000-0000-4000-8000-0000000000f1"
const ROLE = "c1000000-0000-4000-8000-0000000000a1"
const ENTRY = "11111111-0000-4000-8000-000000000001"
const NOW = new Date("2026-12-09T00:00:00.000Z")

const fake = createFakeDb({
  user: [
    { id: HOME_USER, tenantId: HOME_TENANT_ID, idpUserId: "idp|home", idpGroupsSnapshot: ["ops"], isOwner: false },
    { id: FOREIGN_USER, tenantId: FOREIGN_TENANT_ID, idpUserId: "idp|foreign", idpGroupsSnapshot: null, isOwner: false },
    {
      id: INTRUDER_USER,
      tenantId: HOME_TENANT_ID,
      idpUserId: "idp|intruder",
      idpGroupsSnapshot: ["local_admin_group", "LOCAL_ADMIN_GROUP"],
      isOwner: false,
    },
    { id: OWNER_USER, tenantId: HOME_TENANT_ID, idpUserId: "local:owner", idpGroupsSnapshot: null, isOwner: true },
  ],
  enrollment_activation: [
    {
      id: HOME_DEVICE,
      tenantId: HOME_TENANT_ID,
      tokenId: "e1000000-0000-4000-8000-0000000000a1",
      status: "active",
      hostname: "build-01",
      makProtection: "software",
    },
    {
      id: FOREIGN_DEVICE,
      tenantId: FOREIGN_TENANT_ID,
      tokenId: "e9000000-0000-4000-8000-0000000000f1",
      status: "active",
      hostname: "build-01",
      makProtection: "software",
    },
  ],
  agent_registration: [],
  elevated_execution_entry: [
    {
      id: ENTRY,
      tenantId: HOME_TENANT_ID,
      mode: "approve",
      people: { kind: "selected", userIds: [], roleIds: [ROLE] },
      devices: { kind: "selected", activationIds: [HOME_DEVICE], tokenIds: [], hostnames: [] },
      requireHardwareKey: false,
      expiresAt: null,
      note: "",
      enabled: true,
    },
  ],
})

const state = { clone: false, lookups: [] as Array<readonly string[]> }

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  ...actualRoles,
  resolveMatchedRoleIdsForSubject: async (input: { groups: readonly string[] }) => {
    state.lookups.push(input.groups)
    return input.groups.includes("ops") ? [ROLE] : []
  },
}))
mock.module("#lib/server/enrollment/clone-detection.ts", () => ({
  ...actualClones,
  suspectedCloneIds: async (_tenantId: string, ids: readonly string[]) => new Set(state.clone ? ids : []),
}))

const { effectiveFor } = await import("./effective")

beforeEach(() => {
  state.clone = false
  state.lookups = []
})

describe("effectiveFor", () => {
  it("resolves the person's roles from the stored group snapshot and names the deciding entry", async () => {
    const result = await effectiveFor(HOME_TENANT_ID, HOME_USER, HOME_DEVICE, NOW)
    expect(result.mode).toBe("approve")
    expect(result.decidedBy).toBe(ENTRY)
    expect(result.warnings).toContain("no_reported_hostname")
  })

  it("refuses and says why when the device is suspected to be a clone", async () => {
    state.clone = true
    const result = await effectiveFor(HOME_TENANT_ID, HOME_USER, HOME_DEVICE, NOW)
    expect(result.mode).toBe("refuse")
    expect(result.warnings).toEqual(expect.arrayContaining(["clone_suspected", "decided_by_default"]))
  })

  it("gives the owner group only to the owner, never to a snapshot that names it", async () => {
    await effectiveFor(HOME_TENANT_ID, INTRUDER_USER, HOME_DEVICE, NOW)
    await effectiveFor(HOME_TENANT_ID, OWNER_USER, HOME_DEVICE, NOW)
    expect(state.lookups).toEqual([[], ["local_admin_group"]])
  })

  it("answers not found for a person or device of another tenant", async () => {
    await expect(effectiveFor(HOME_TENANT_ID, FOREIGN_USER, HOME_DEVICE, NOW)).rejects.toMatchObject({ status: 404 })
    await expect(effectiveFor(HOME_TENANT_ID, HOME_USER, FOREIGN_DEVICE, NOW)).rejects.toMatchObject({ status: 404 })
  })
})
