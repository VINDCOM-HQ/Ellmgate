import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import {
  applicabilityChoices,
  CONSOLE_OWNER_GROUP_ID,
  roleToForm,
  type IdentityProviderGroupsAccess,
  type RoleRecord,
} from "#lib/role-form.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/roles"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: RolesPage } = await import("./+page.svelte")
const { default: RoleApplicabilityPicker } = await import("#lib/components/roles/RoleApplicabilityPicker.svelte")
const { default: RolesHelpSheet } = await import("#lib/components/roles/RolesHelpSheet.svelte")

const CREATE_BUTTON = /<button[^>]*>(<!--[^>]*-->|<svg[\s\S]*?<\/svg>|\s)*Create role\s*<\/button>/
const GROUP_WORDING = /identity provider group|IdP group|group ID|local_admin_group/i
const COMMUNITY = { ssoConfigured: false, licenseFeatureAccess: { oidcSso: "needs_enterprise" } }
const ENTERPRISE = { ssoConfigured: true, licenseFeatureAccess: { oidcSso: "available" } }
const ENTERPRISE_UNCONFIGURED = { ssoConfigured: false, licenseFeatureAccess: { oidcSso: "available" } }

function renderFor(permissionFlags: Record<string, boolean>): string {
  appPage.data = { permissionFlags, ...COMMUNITY }
  return render(RolesPage).body
}

function storedRole(overrides: Partial<RoleRecord>): RoleRecord {
  return {
    id: "c1000000-0000-4000-8000-000000000001",
    name: "Global Administrator",
    idpGroupIds: [CONSOLE_OWNER_GROUP_ID],
    permissions: {},
    applicability: "explicit_groups",
    isSystem: true,
    ...overrides,
  }
}

function renderPicker(role: RoleRecord | null, groupsAccess: IdentityProviderGroupsAccess): string {
  const form = role ? roleToForm(role, [], groupsAccess) : null
  return render(RoleApplicabilityPicker, {
    props: {
      applicability: form?.applicability ?? "explicit_subjects",
      choices: applicabilityChoices(groupsAccess, role),
      users: [],
      usersLoading: false,
      assignedUserIds: [],
      groupIds: form?.groupIds ?? [],
      groupsAccess,
      droppedAssigneeCount: 0,
      onApplicabilityChange: () => undefined,
      onUsersChange: () => undefined,
      onGroupsChange: () => undefined,
    },
  }).body
}

function renderHelp(data: Record<string, unknown>): string {
  appPage.data = data
  return render(RolesHelpSheet, { props: { open: true, ssoConfigured: data.ssoConfigured === true } }).body
}

describe("/roles page", () => {
  it("offers Create Role to manage_admin_roles and manage_role_assignments only", () => {
    expect(renderFor({ console_access: true, manage_admin_roles: true })).toMatch(CREATE_BUTTON)
    expect(renderFor({ console_access: true, manage_role_assignments: true })).toMatch(CREATE_BUTTON)
    const reader = renderFor({ console_access: true, view_configuration: true, manage_users: true })
    expect(reader).not.toMatch(CREATE_BUTTON)
    expect(reader).toContain(
      "Read only. Changing roles needs the Manage administrator roles or Assign end-user roles permission.",
    )
  })

  it("reads the edition from the identity provider licence flag, not from a configured identity provider", () => {
    const source = readFileSync(join(import.meta.dir, "RoleConfiguration.svelte"), "utf8")
    expect(source).toMatch(/identityProviderGroupsAccess\(page\.data\)/)
    expect(source).not.toMatch(/ssoConfigured/)
  })
})

describe("role applicability picker", () => {
  it("shows the console owner mapping read only with no group wording in Community", () => {
    const body = renderPicker(storedRole({}), "unavailable")
    expect(body).toContain("Console owner account (built in)")
    expect(body).toContain("Specific users")
    expect(body).not.toMatch(GROUP_WORDING)
    expect(body).not.toContain("<textarea")
  })

  it("opens any other group-scoped role on Specific users in Community", () => {
    const body = renderPicker(
      storedRole({ name: "Engineers", isSystem: false, idpGroupIds: ["okta-eng"] }),
      "unavailable",
    )
    expect(body).not.toMatch(GROUP_WORDING)
    expect(body).not.toContain("Console owner")
    expect(body).toMatch(/value="explicit_subjects"[^>]*checked/)
  })

  it("offers no group option for a new role in Community", () => {
    expect(renderPicker(null, "unavailable")).not.toMatch(GROUP_WORDING)
  })

  it("keeps the group editor for a group-scoped role in Enterprise", () => {
    const body = renderPicker(storedRole({ idpGroupIds: ["okta-eng"] }), "available")
    expect(body).toContain("Identity provider groups")
    expect(body).toContain("<textarea")
  })

  it("shows the group option disabled until an Enterprise identity provider is configured", () => {
    const body = renderPicker(null, "unconfigured")
    expect(body).toContain("Identity provider groups")
    expect(body).toContain("Configure an identity provider first.")
    expect(body).toMatch(/value="explicit_groups"[^>]*disabled/)
  })
})

describe("roles help", () => {
  it("never mentions identity provider groups in Community", () => {
    const body = renderHelp(COMMUNITY)
    expect(body).not.toMatch(GROUP_WORDING)
    expect(body).not.toContain('href="/identity-provider"')
    expect(body).toContain("Console owner")
  })

  it("describes groups in Enterprise once an identity provider is configured", () => {
    expect(renderHelp(ENTERPRISE)).toContain("Identity provider groups")
    expect(renderHelp(ENTERPRISE_UNCONFIGURED)).toContain("Identity provider groups can be chosen once")
  })
})
