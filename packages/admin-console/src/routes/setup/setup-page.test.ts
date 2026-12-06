import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: { authMode: "local", setupCompleted: false },
  url: new URL("http://localhost/setup"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ goto: async () => {}, refreshAll: async () => {} }))

const { default: SetupPage } = await import("./+page.svelte")
const { default: RecoveryKeySheet } = await import("#lib/components/RecoveryKeySheet.svelte")

function inputTag(body: string, marker: string): string {
  const tag = body.match(/<input[^>]*>/g)?.find((candidate) => candidate.includes(marker))
  if (!tag) throw new Error(`no input matching ${marker}`)
  return tag
}

describe("/setup page", () => {
  it("asks for the one-time setup code before the owner account can be created", () => {
    const body = render(SetupPage).body
    expect(body).toContain("Setup code")
    const codeInput = inputTag(body, 'autocomplete="one-time-code"')
    expect(codeInput).toContain("required")
    expect(body).toContain("docker logs")
    expect(body).toMatch(/<button type="submit" class="login-button[^"]*" disabled[^>]*>/)
  })

  it("states the 12 to 128 character rule on the owner password", () => {
    const body = render(SetupPage).body
    expect(inputTag(body, 'placeholder="12 to 128 characters"')).toContain('type="password"')
    expect(body).toContain("12 to 128 characters, stored with Argon2id.")
    expect(body).not.toContain("Minimum 12 characters")
  })

  it("shows the recovery key sheet once, with the private key and a stored-offline confirmation", () => {
    const sheet = {
      type: "ellmgate-recovery-key",
      v: 1,
      deploymentId: "deployment-1",
      kid: "rk-1",
      publicKey: "public-key-value",
      privateKey: "private-key-value",
      createdAt: "2026-11-28T00:00:00.000Z",
      checksum: "checksum-value",
    }
    const body = render(RecoveryKeySheet, {
      props: { sheet, confirmLabel: "Continue to the console", embedded: true, onConfirmed: () => {} },
    }).body
    expect(body).toContain("Save your deployment recovery key")
    expect(body).toContain("This key is shown once and is not stored by the console.")
    expect(body).toContain("private-key-value")
    expect(body).toContain("rk-1")
    expect(body).toContain("cannot be shown again")
    expect(body).toMatch(/<button[^>]*class="recovery-sheet-primary[^"]*" disabled[^>]*>Continue to the console</)
  })
})
