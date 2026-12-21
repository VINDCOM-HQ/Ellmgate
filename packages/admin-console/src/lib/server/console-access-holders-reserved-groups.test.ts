import { describe, it, expect, mock } from "bun:test"
import { roleSubjectAssignmentTable, roleTable, userTable } from "#schema"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"

const TENANT = "11111111-1111-4111-8111-111111111111"

const users = [
  {
    id: "u-owner",
    subjectId: "local:owner@corp.example",
    isOwner: true,
    enabled: true,
    suspendedAt: null,
    groups: null,
  },
  {
    id: "u-intruder",
    subjectId: "idp-intruder",
    isOwner: false,
    enabled: true,
    suspendedAt: null,
    groups: ["local_admin_group", "LOCAL_ADMIN_GROUP", " local_admin_group "],
  },
]

const roles = [
  {
    id: "r-global-admin",
    permissions: { ...GLOBAL_ADMINISTRATOR_PERMISSIONS },
    applicability: "explicit_groups",
    idpGroupIds: ["local_admin_group"],
    entraGroupIds: ["local_admin_group"],
  },
]

function rowsFor(table: unknown): readonly unknown[] {
  if (table === userTable) return users
  if (table === roleTable) return roles
  if (table === roleSubjectAssignmentTable) return []
  return []
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: (table: unknown) => ({
        where: async () => rowsFor(table),
      }),
    }),
  }),
}))

const { ConsoleAccessHolders } = await import("./console-access-holders")

describe("ConsoleAccessHolders.load and the reserved owner group", () => {
  it("never counts an identity provider user whose group snapshot names the owner group", async () => {
    const state = await ConsoleAccessHolders.load(TENANT)
    expect(state.users.find((user) => user.id === "u-intruder")?.groups).toEqual([])
    expect(ConsoleAccessHolders.globalAdministrators(state)).toEqual(["u-owner"])
    expect(ConsoleAccessHolders.holders(state)).toEqual(["u-owner"])
  })
})
