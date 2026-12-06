import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/roles"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: RolesPage } = await import("./+page.svelte")

const CREATE_BUTTON = /<button[^>]*>(<!--[^>]*-->|<svg[\s\S]*?<\/svg>|\s)*Create Role\s*<\/button>/

function renderFor(permissionFlags: Record<string, boolean>): string {
  appPage.data = { permissionFlags, ssoConfigured: false }
  return render(RolesPage).body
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
})
