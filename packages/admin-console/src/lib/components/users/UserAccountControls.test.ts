import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import type { User } from "./user-directory.ts"
import type { UserActions } from "./user-actions.ts"

registerSvelteSsr()

mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))

const { default: UserAccountControls } = await import("./UserAccountControls.svelte")

function user(overrides: Partial<User>): User {
  return {
    id: "u-member",
    email: "member@example.com",
    displayName: "Member Person",
    entraObjectId: "",
    idpUserId: "u-member",
    enabled: true,
    authSource: "local",
    isOwner: false,
    lastLoginAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    accountKind: "human",
    ...overrides,
  }
}

function controls(target: User, lock: UserActions.Lock | null, canResetPassword: boolean): string {
  return render(UserAccountControls, {
    props: {
      user: target,
      lock,
      canResetPassword,
      toggling: false,
      suspending: false,
      onToggleEnabled: () => undefined,
      onSuspend: () => undefined,
      onRestore: () => undefined,
    },
  }).body
}

const BUTTON_ELEMENT = /<button[^>]*>([\s\S]*?)<\/button>/g
const RENDER_MARKER = /<!--[^>]*-->/g

function buttonLabels(body: string): string[] {
  return [...body.matchAll(BUTTON_ELEMENT)].map((match) => (match[1] ?? "").replaceAll(RENDER_MARKER, "").trim())
}

describe("UserAccountControls", () => {
  it("offers disable, suspend and reset password on an enabled member to a user administrator", () => {
    const body = controls(user({}), null, true)
    expect(buttonLabels(body)).toContain("Disable User")
    expect(buttonLabels(body)).toContain("Suspend")
    expect(buttonLabels(body)).toContain("Reset password")
  })

  it("hides reset password for a disabled user and offers Enable instead", () => {
    const body = controls(user({ enabled: false }), null, false)
    expect(body).toContain("Disabled")
    expect(buttonLabels(body)).toContain("Enable User")
    expect(buttonLabels(body)).not.toContain("Reset password")
    expect(body).not.toContain("Reset password")
  })

  it("shows the account state read only, with no actions, to a viewer without manage_users", () => {
    const body = controls(user({}), "manage_users_required", false)
    expect(body).toContain("Active")
    expect(buttonLabels(body)).not.toContain("Disable User")
    expect(buttonLabels(body)).not.toContain("Suspend")
    expect(body).not.toContain("Reset password")
    expect(body).toContain("Read only. Changing users needs the Manage users permission.")
  })

  it("locks disable and suspend on someone with console access for a viewer without manage_admin_roles", () => {
    const body = controls(user({ suspendedAt: "2026-11-20T00:00:00.000Z" }), "global_administrator_required", false)
    expect(body).toContain("Suspended")
    expect(buttonLabels(body)).not.toContain("Disable User")
    expect(buttonLabels(body)).not.toContain("Restore")
    expect(body).toContain("Only a Global Administrator can change someone who can sign in to the management console.")
  })

  it("offers no suspension on the owner or a service account", () => {
    expect(buttonLabels(controls(user({ isOwner: true }), null, false))).not.toContain("Suspend")
    expect(buttonLabels(controls(user({ accountKind: "integration" }), null, false))).not.toContain("Suspend")
  })
})
