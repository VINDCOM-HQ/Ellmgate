import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/users"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: UsersPage } = await import("./+page.svelte")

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
