import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import type { User } from "./user-directory.ts"
import type { UserActions } from "./user-actions.ts"

registerSvelteSsr()

const { default: UsersTable } = await import("./UsersTable.svelte")

function user(overrides: Partial<User> & Pick<User, "id" | "email" | "displayName">): User {
  return {
    entraObjectId: "",
    idpUserId: overrides.id,
    enabled: true,
    authSource: "local",
    isOwner: false,
    lastLoginAt: "2026-11-01T00:00:00.000Z",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    accountKind: "human",
    ...overrides,
  }
}

const viewer = user({ id: "u-viewer", email: "Viewer@Example.com", displayName: "Viewer Person" })
const owner = user({ id: "u-owner", email: "owner@example.com", displayName: "Owner Person", isOwner: true })
const member = user({ id: "u-member", email: "member@example.com", displayName: "Member Person" })
const disabled = user({ id: "u-disabled", email: "gone@example.com", displayName: "Disabled Person", enabled: false })
const integration = user({
  id: "u-integration",
  email: "key-ci@integrations.local",
  displayName: "CI pipeline",
  accountKind: "integration",
  integrationKey: { id: "k-1", label: "CI key", roleIds: [], revoked: false },
})

const rows = [viewer, owner, member, disabled, integration]

function tableBody(actionLock: (user: User) => UserActions.Lock | null = () => null): string {
  return render(UsersTable, {
    props: {
      users: rows,
      filteredUsers: rows,
      roles: [],
      loading: false,
      error: "",
      activeFilterCount: 0,
      isCommunityMode: true,
      togglingId: null,
      viewerEmail: "viewer@example.com",
      getDisplayRoleNames: () => [],
      openUserDetail: () => undefined,
      requestDeleteUser: () => undefined,
      toggleEnabled: () => undefined,
      actionLock,
    },
  }).body
}

function rowOf(body: string, email: string): string {
  const row = body.split("<tr").find((chunk) => chunk.includes(email))
  if (!row) throw new Error(`no row for ${email}`)
  return row
}

const DELETE_BUTTON = />(<!--\[-?\d*-->)?\s*Delete\s*(<!--\]-->)?\s*<\/button>/
const DISABLE_BUTTON = />(<!--\[-?\d*-->)?\s*Disable\s*(<!--\]-->)?\s*<\/button>/
const ENABLE_BUTTON = />(<!--\[-?\d*-->)?\s*Enable\s*(<!--\]-->)?\s*<\/button>/

describe("UsersTable row actions", () => {
  it("offers no delete on the signed-in viewer's own row and still offers it on another local member", () => {
    const body = tableBody()
    expect(rowOf(body, "Viewer@Example.com")).not.toMatch(DELETE_BUTTON)
    expect(rowOf(body, "member@example.com")).toMatch(DELETE_BUTTON)
  })

  it("offers no delete on the owner's row", () => {
    const body = tableBody()
    expect(rowOf(body, "owner@example.com")).toContain("Owner Person")
    expect(rowOf(body, "owner@example.com")).not.toMatch(DELETE_BUTTON)
  })

  it("shows a user backing an integration key as a service account managed in Keys with no enable, disable or delete", () => {
    const row = rowOf(tableBody(), "key-ci@integrations.local")
    expect(row).toContain("Service account")
    expect(row).toContain("Manage in Keys")
    expect(row).not.toMatch(DELETE_BUTTON)
    expect(row).not.toMatch(DISABLE_BUTTON)
    expect(row).not.toMatch(ENABLE_BUTTON)
  })

  it("shows a disabled user as Disabled and offers Enable instead of Disable", () => {
    const body = tableBody()
    const row = rowOf(body, "gone@example.com")
    expect(row).toContain(">Disabled<")
    expect(row).toMatch(ENABLE_BUTTON)
    expect(row).not.toMatch(DISABLE_BUTTON)
    expect(rowOf(body, "member@example.com")).toMatch(DISABLE_BUTTON)
  })

  it("offers no enable, disable or delete to a viewer without manage_users and marks each row read only", () => {
    const body = tableBody(() => "manage_users_required")
    for (const email of ["member@example.com", "gone@example.com", "owner@example.com"]) {
      const row = rowOf(body, email)
      expect(row).not.toMatch(DELETE_BUTTON)
      expect(row).not.toMatch(DISABLE_BUTTON)
      expect(row).not.toMatch(ENABLE_BUTTON)
      expect(row).toContain("Read only")
      expect(row).toContain('title="Read only. Changing users needs the Manage users permission."')
    }
  })

  it("locks disable and delete on someone with console access for a viewer without manage_admin_roles and keeps them on a member", () => {
    const body = tableBody((target) => (target.id === "u-disabled" ? "global_administrator_required" : null))
    const locked = rowOf(body, "gone@example.com")
    expect(locked).not.toMatch(ENABLE_BUTTON)
    expect(locked).not.toMatch(DELETE_BUTTON)
    expect(locked).toContain("Global Administrator only")
    expect(locked).toContain(
      'title="Only a Global Administrator can change someone who can sign in to the management console."',
    )
    const open = rowOf(body, "member@example.com")
    expect(open).toMatch(DISABLE_BUTTON)
    expect(open).toMatch(DELETE_BUTTON)
  })
})
