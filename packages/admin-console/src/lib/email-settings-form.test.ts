import { describe, expect, it } from "bun:test"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import {
  EMAIL_SETTINGS_HELP,
  EMAIL_TEST_HELP,
  buildEmailUpdate,
  emailFormFromSettings,
  emailTestResultMessage,
  needsPasswordAgain,
  portForSecurity,
  type EmailForm,
} from "./email-settings-form"

const STORED: MailSettings.Settings = {
  enabled: true,
  host: "smtp.corp.example",
  port: 587,
  security: "starttls",
  username: "ellmgate-console",
  passwordConfigured: true,
  fromAddress: "console@corp.example",
  replyTo: null,
  configured: true,
  updatedAt: "2026-11-28T00:00:00.000Z",
}

function form(overrides: Partial<EmailForm> = {}): EmailForm {
  return { ...emailFormFromSettings(STORED), ...overrides }
}

describe("email settings form", () => {
  it("loads the stored settings with an empty password field", () => {
    expect(emailFormFromSettings(STORED)).toEqual({
      enabled: true,
      host: "smtp.corp.example",
      port: "587",
      security: "starttls",
      username: "ellmgate-console",
      password: "",
      fromAddress: "console@corp.example",
      replyTo: "",
    })
    expect(emailFormFromSettings(MailSettings.UNCONFIGURED)).toMatchObject({ enabled: false, host: "", port: "587" })
  })

  it("keeps the stored password when the field is left empty and the server is unchanged", () => {
    expect(buildEmailUpdate(form(), STORED)).toEqual({
      ok: true,
      body: {
        enabled: true,
        host: "smtp.corp.example",
        port: 587,
        security: "starttls",
        username: "ellmgate-console",
        fromAddress: "console@corp.example",
        replyTo: null,
      },
    })
  })

  it("asks for the password again when the server, port or user name changes", () => {
    for (const change of [{ host: "smtp.other.example" }, { port: "2525" }, { username: "other" }]) {
      expect(needsPasswordAgain(form(change), STORED)).toBe(true)
      expect(buildEmailUpdate(form(change), STORED)).toEqual({
        ok: false,
        message: MailSettings.PROBLEM_MESSAGES.mail_password_reenter,
      })
    }
    expect(needsPasswordAgain(form({ host: "smtp.other.example", password: "new" }), STORED)).toBe(false)
  })

  it("clears the password with the user name", () => {
    const built = buildEmailUpdate(form({ username: "  " }), STORED)
    expect(built.ok && built.body).toMatchObject({ username: null, password: null })
  })

  it("refuses values the console would refuse, with a message per field", () => {
    expect(buildEmailUpdate(form({ host: "smtp.corp.example:25" }), STORED)).toMatchObject({ ok: false })
    expect(buildEmailUpdate(form({ port: "0" }), STORED)).toMatchObject({ ok: false })
    expect(buildEmailUpdate(form({ port: "abc" }), STORED)).toMatchObject({ ok: false })
    expect(buildEmailUpdate(form({ fromAddress: "Console <c@corp.example>" }), STORED)).toMatchObject({ ok: false })
    expect(buildEmailUpdate(form({ replyTo: "a@corp.example\nBcc: b@x.example" }), STORED)).toMatchObject({ ok: false })
  })

  it("suggests the standard port when the security mode changes and the port was the other default", () => {
    expect(portForSecurity("tls", "587")).toBe("465")
    expect(portForSecurity("starttls", "465")).toBe("587")
    expect(portForSecurity("tls", "2465")).toBe("2465")
  })

  it("explains each test result with the console's message", () => {
    expect(emailTestResultMessage(200, { data: { outcome: "sent", recipients: 1 } })).toEqual({
      ok: true,
      message: "Test email sent to your console address. Check your inbox.",
    })
    const refused = {
      error: { code: "mail_tls_failed", message: MailSettings.FAILURE_MESSAGES.tls_failed, status: 502 },
    }
    expect(emailTestResultMessage(502, refused)).toEqual({
      ok: false,
      message: MailSettings.FAILURE_MESSAGES.tls_failed,
    })
    expect(emailTestResultMessage(403, null)).toEqual({
      ok: false,
      message: "Only platform administrators can send a test email.",
    })
  })

  it("states the TLS rule and who gets the test, without em or en dashes", () => {
    expect(EMAIL_SETTINGS_HELP).toContain("TLS 1.2")
    expect(EMAIL_TEST_HELP).toContain("your own")
    const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`)
    for (const text of [EMAIL_SETTINGS_HELP, EMAIL_TEST_HELP]) expect(text).not.toMatch(dashes)
  })
})
