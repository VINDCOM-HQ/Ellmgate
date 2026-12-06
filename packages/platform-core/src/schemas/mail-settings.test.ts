import { describe, expect, it } from "bun:test"
import { MailSettings } from "./mail-settings"

const VALID_UPDATE: MailSettings.Update = {
  enabled: true,
  host: "smtp.example.com",
  port: 587,
  security: "starttls",
  username: "ellmgate-console",
  password: "relay-password-value",
  fromAddress: "console@example.com",
  replyTo: "security@example.com",
}

const CRLF_VALUES = ["a\r\nBcc: victim@example.com", "a\nb", "a\rb", "a\u0000b", "a\u007fb"]

describe("MailSettings", () => {
  it("starts unconfigured, off, on STARTTLS port 587 and with no password", () => {
    expect(MailSettings.UNCONFIGURED).toEqual({
      enabled: false,
      host: null,
      port: 587,
      security: "starttls",
      username: null,
      passwordConfigured: false,
      fromAddress: null,
      replyTo: null,
      configured: false,
      updatedAt: null,
    })
    expect(MailSettings.Settings.safeParse(MailSettings.UNCONFIGURED).success).toBe(true)
  })

  it("offers only STARTTLS and implicit TLS, never a plain-text connection", () => {
    expect(MailSettings.SECURITY_MODES).toEqual(["starttls", "tls"])
    for (const security of ["none", "plain", "ssl", "", "STARTTLS"]) {
      expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, security }).success).toBe(false)
    }
    expect(MailSettings.DEFAULT_PORTS).toEqual({ starttls: 587, tls: 465 })
  })

  it("accepts a valid update and canonicalises the host to lower case", () => {
    const parsed = MailSettings.Update.parse({ ...VALID_UPDATE, host: " SMTP.Example.COM " })
    expect(parsed.host).toBe("smtp.example.com")
    expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, host: "10.0.0.25" }).success).toBe(true)
  })

  it("refuses hosts that are not a DNS name or IPv4 address", () => {
    for (const host of [
      "",
      "smtp example.com",
      "smtp.example.com:25",
      "https://smtp.example.com",
      "-bad.example",
      "a..b",
      `${"a".repeat(64)}.example.com`,
      "smtp.example.com\r\n",
    ]) {
      expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, host }).success).toBe(false)
    }
  })

  it("holds the port to 1 to 65535 whole numbers", () => {
    for (const port of [0, 65536, 25.5, -1]) {
      expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, port }).success).toBe(false)
    }
  })

  it("refuses CR, LF and other control characters in every header and credential field", () => {
    for (const value of CRLF_VALUES) {
      for (const field of ["username", "password", "fromAddress", "replyTo"] as const) {
        expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, [field]: value }).success).toBe(false)
      }
      expect(
        MailSettings.Update.safeParse({ ...VALID_UPDATE, fromAddress: `console@example.com${value}` }).success,
      ).toBe(false)
    }
  })

  it("refuses addresses with display names, lists or quotes", () => {
    for (const address of [
      "Console <console@example.com>",
      "a@example.com, b@example.com",
      '"a"@example.com',
      "a@example.com;b@example.com",
      "not-an-address",
    ]) {
      expect(MailSettings.Address.safeParse(address).success).toBe(false)
    }
    expect(MailSettings.Address.safeParse("console@mail.example.com").success).toBe(true)
  })

  it("refuses unknown fields such as a tenant id or a plain-text flag", () => {
    expect(
      MailSettings.Update.safeParse({ ...VALID_UPDATE, tenantId: "b0000000-0000-1000-8000-000000000002" }).success,
    ).toBe(false)
    expect(MailSettings.Update.safeParse({ ...VALID_UPDATE, allowPlainText: true }).success).toBe(false)
  })

  it("needs the password again when a stored password would follow a new host, port or user name", () => {
    const stored = { host: "smtp.example.com", port: 587, username: "ellmgate-console", passwordConfigured: true }
    const keep = { ...VALID_UPDATE, password: undefined }
    expect(MailSettings.credentialProblem(keep, stored)).toBeNull()
    expect(MailSettings.credentialProblem({ ...keep, host: "smtp.attacker.example" }, stored)).toBe(
      "mail_password_reenter",
    )
    expect(MailSettings.credentialProblem({ ...keep, port: 2525 }, stored)).toBe("mail_password_reenter")
    expect(MailSettings.credentialProblem({ ...keep, username: "other" }, stored)).toBe("mail_password_reenter")
    expect(
      MailSettings.credentialProblem({ ...keep, host: "smtp.attacker.example", password: "new-password" }, stored),
    ).toBeNull()
  })

  it("pairs the user name and password", () => {
    const none = { host: null, port: 587, username: null, passwordConfigured: false }
    expect(MailSettings.credentialProblem({ ...VALID_UPDATE, password: undefined }, none)).toBe(
      "mail_password_required",
    )
    expect(MailSettings.credentialProblem({ ...VALID_UPDATE, username: null }, none)).toBe("mail_username_required")
    expect(MailSettings.credentialProblem({ ...VALID_UPDATE, username: null, password: null }, none)).toBeNull()
    expect(MailSettings.credentialProblem({ ...VALID_UPDATE, password: null }, none)).toBe("mail_password_required")
  })

  it("caps a message at 20 recipients and refuses header injection in the subject", () => {
    const message = { to: ["a@example.com"], subject: "Canary token tripped", text: "Body\r\nline two\ttab" }
    expect(MailSettings.Message.safeParse(message).success).toBe(true)
    const many = Array.from({ length: MailSettings.LIMITS.recipientsMax + 1 }, (_, i) => `admin${i}@example.com`)
    expect(MailSettings.Message.safeParse({ ...message, to: many }).success).toBe(false)
    expect(MailSettings.Message.safeParse({ ...message, to: [] }).success).toBe(false)
    for (const value of CRLF_VALUES) {
      expect(MailSettings.Message.safeParse({ ...message, subject: value }).success).toBe(false)
    }
    expect(MailSettings.Message.safeParse({ ...message, text: "bad\u0000body" }).success).toBe(false)
    expect(MailSettings.Message.safeParse({ ...message, to: ["a@example.com\r\nBcc: b@example.com"] }).success).toBe(
      false,
    )
  })

  it("explains every problem and failure without em or en dashes", () => {
    const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`)
    const texts = [...Object.values(MailSettings.PROBLEM_MESSAGES), ...Object.values(MailSettings.FAILURE_MESSAGES)]
    expect(texts.length).toBeGreaterThan(0)
    for (const text of texts) expect(text).not.toMatch(dashes)
    expect(Object.keys(MailSettings.FAILURE_MESSAGES).sort()).toEqual([...MailSettings.FAILURE_KINDS].sort())
  })
})
