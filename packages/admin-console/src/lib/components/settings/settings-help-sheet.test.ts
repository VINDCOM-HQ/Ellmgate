import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: SettingsHelpSheet } = await import("./SettingsHelpSheet.svelte")

function helpSheet(licensed: boolean): string {
  return render(SettingsHelpSheet, { props: { open: true, ssoLicensed: licensed, retentionLicensed: licensed } }).body
}

describe("settings help sheet", () => {
  it("explains the encryption keys and the warnings that come with them", () => {
    const html = helpSheet(false)
    expect(html).toContain('data-testid="settings-help-encryption"')
    expect(html).toContain("Back up the key-encryption key apart from the database.")
    expect(html).toContain("no stored secret in a restored database can be decrypted")
    expect(html).toContain("at once if you suspect the key is compromised")
    expect(html).toContain("Only the deployment owner can generate or rotate it")
  })

  it("keeps the longer session and tenant explanations out of the page", () => {
    const html = helpSheet(false)
    expect(html).toContain('data-testid="settings-help-sessions"')
    expect(html).toContain("the gateway refuses every AI request")
    expect(html).toContain("PCI DSS 8.2.8")
    expect(html).toContain("Idle timeouts cannot be turned off.")
  })

  it("leaves Enterprise-only sections out of Community", () => {
    const community = helpSheet(false)
    expect(community).not.toContain("Data retention.")
    expect(community).not.toContain("Identity Provider")
    const enterprise = helpSheet(true)
    expect(enterprise).toContain("Data retention.")
    expect(enterprise).toContain("Identity Provider")
  })
})
