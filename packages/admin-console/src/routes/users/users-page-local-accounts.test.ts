import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/users"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {}, beforeNavigate: () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: UsersPage } = await import("./+page.svelte")
const { default: UsersHelpSheet } = await import("#lib/components/users/UsersHelpSheet.svelte")
const { default: UsersTable } = await import("#lib/components/users/UsersTable.svelte")

const GROUP_WORDING = /IdP|identity provider group|group ID/i
const COMMUNITY = { authMode: "local", licenseFeatureAccess: { oidcSso: "needs_enterprise" } }
const ENTERPRISE = { authMode: "oidc", ssoConfigured: true, licenseFeatureAccess: { oidcSso: "available" } }

function renderHelp(data: Record<string, unknown>): string {
  appPage.data = data
  return render(UsersHelpSheet, { props: { open: true } }).body
}

function renderEmptyTable(isCommunityMode: boolean): string {
  return render(UsersTable, {
    props: {
      users: [],
      filteredUsers: [],
      roles: [],
      loading: false,
      error: "",
      activeFilterCount: 0,
      isCommunityMode,
      togglingId: null,
      viewerEmail: "viewer@example.com",
      getDisplayRoleNames: () => [],
      openUserDetail: () => undefined,
      requestDeleteUser: () => undefined,
      toggleEnabled: () => undefined,
      actionLock: () => null,
    },
  }).body
}

function renderFor(authMode: string, permissionFlags: Record<string, boolean> = { manage_users: true }): string {
  appPage.data = { authMode, permissionFlags, isOwner: true }
  return render(UsersPage).body
}

describe("users page local accounts", () => {
  it("offers Add user for local member accounts only while the console signs people in itself", () => {
    expect(renderFor("local")).toContain("Add user")
    expect(renderFor("oidc")).not.toContain("Add user")
  })

  it("describes identity provider accounts instead of local ones once an identity provider signs people in", () => {
    const body = renderFor("oidc")
    expect(body).toMatch(/identity provider/i)
    expect(body).not.toContain("Create a local member account")
  })

  it("offers Add user only to manage_users and tells anyone else the page is read only", () => {
    const reader = renderFor("local", { console_access: true, view_configuration: true })
    expect(reader).not.toContain("Add user")
    expect(reader).toContain("Read only. Changing users needs the Manage users permission.")
    expect(renderFor("local")).not.toContain("Read only. Changing users needs the Manage users permission.")
  })
})

describe("users page identity provider wording", () => {
  it("never mentions IdP groups or SSO in the Community help", () => {
    const body = renderHelp(COMMUNITY)
    expect(body).not.toMatch(GROUP_WORDING)
    expect(body).not.toContain("SSO")
    expect(body).toContain("Add user")
    expect(body).toContain("Sign-in ID")
  })

  it("keeps the IdP group explanation in the Enterprise help", () => {
    const body = renderHelp(ENTERPRISE)
    expect(body).toContain("their identity provider groups include one of the role")
    expect(body).toContain("applies to <strong class=\"text-[var(--ellmgate-text)]\">nobody</strong>")
    expect(body).toContain("IdP user ID")
  })

  it("describes local accounts in the empty table instead of SSO provisioning", () => {
    const community = renderEmptyTable(true)
    expect(community).toContain("Local accounts appear here once they are created.")
    expect(community).not.toContain("SSO")
    expect(renderEmptyTable(false)).toContain("auto-provisioned when they sign in via SSO")
  })

  it("gates the identity ID label, the matched roles sentence and the footer on the licence", () => {
    const source = readFileSync(join(import.meta.dir, "UsersView.svelte"), "utf8")
    expect(source).toContain('identityProviderGroupsAvailable(page.data) ? "IdP User ID" : "Sign-in ID"')
    expect(source).toMatch(
      /\{#if identityProviderGroupsAvailable\(page\.data\)\}\s*A role matches when the user is assigned to it, was in one of its IdP groups/,
    )
    expect(source).toMatch(
      /\{:else if identityProviderGroupsAvailable\(page\.data\)\}\s*Users are synced from your identity provider on first login\. Role assignments are based on IdP group/,
    )
  })
})
