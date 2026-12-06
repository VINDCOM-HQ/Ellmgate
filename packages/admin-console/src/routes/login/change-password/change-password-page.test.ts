import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: { email: "member@example.com", returnUrl: null, resetNotice: null },
  url: new URL("http://localhost/login/change-password"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ goto: async () => {}, refreshAll: async () => {} }))
mock.module("#lib/console-logout.ts", () => ({ logout: async () => {} }))

const { default: ChangePasswordPage } = await import("./+page.svelte")

function passwordInputs(body: string): readonly string[] {
  return body.match(/<input[^>]*type="password"[^>]*>/g) ?? []
}

describe("/login/change-password page", () => {
  it("holds the new password to 12 to 128 characters before it is sent", () => {
    const body = render(ChangePasswordPage).body
    const [newPassword, confirm] = passwordInputs(body)
    expect(newPassword).toContain('minlength="12"')
    expect(newPassword).toContain('maxlength="128"')
    expect(newPassword).toContain('placeholder="At least 12 characters"')
    expect(confirm).toContain('maxlength="128"')
    expect(body).toMatch(/<button type="submit" class="login-button[^"]*" disabled[^>]*>/)
  })
})
