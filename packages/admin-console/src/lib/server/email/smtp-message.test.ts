import { describe, expect, it } from "bun:test"
import { MailHeaderRefused, buildMessage, dotStuff, encodeHeaderText, type OutgoingMail } from "./smtp-message"

const MAIL: OutgoingMail = {
  from: "console@example.com",
  replyTo: "security@example.com",
  to: ["admin@example.com", "second@example.com"],
  subject: "Ellmgate test email",
  text: "First line\nSecond line\r\n.leading dot",
}

const AT = new Date("2026-11-28T03:04:05.000Z")

function headersOf(message: string): string[] {
  return message.slice(0, message.indexOf("\r\n\r\n")).split("\r\n")
}

function bodyOf(message: string): string {
  const encoded = message.slice(message.indexOf("\r\n\r\n") + 4).replace(/\r\n/g, "")
  return Buffer.from(encoded, "base64").toString("utf8")
}

describe("buildMessage", () => {
  it("writes the RFC 5322 headers with CRLF line ends and a base64 UTF-8 plain-text body", () => {
    const message = buildMessage(MAIL, { now: AT, messageId: "abc123" })
    expect(headersOf(message)).toEqual([
      "From: console@example.com",
      "To: admin@example.com, second@example.com",
      "Reply-To: security@example.com",
      "Subject: Ellmgate test email",
      "Date: Sat, 28 Nov 2026 03:04:05 +0000",
      "Message-ID: <abc123@example.com>",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
    ])
    expect(bodyOf(message)).toBe("First line\r\nSecond line\r\n.leading dot\r\n")
    expect(message.split("\r\n").every((line) => line.length <= 998)).toBe(true)
    expect(message.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/)
  })

  it("leaves Reply-To out when none is set", () => {
    const message = buildMessage({ ...MAIL, replyTo: null }, { now: AT, messageId: "abc123" })
    expect(headersOf(message).some((line) => line.startsWith("Reply-To"))).toBe(false)
  })

  it("encodes a non-ASCII subject as an RFC 2047 encoded word", () => {
    expect(encodeHeaderText("Plain subject")).toBe("Plain subject")
    expect(encodeHeaderText("Kanarienvogel ausgelöst")).toBe(
      `=?UTF-8?B?${Buffer.from("Kanarienvogel ausgelöst", "utf8").toString("base64")}?=`,
    )
  })

  it("refuses CR or LF in every header field instead of sending a second header", () => {
    const injections = [
      "x\r\nBcc: victim@example.com",
      "x\nBcc: victim@example.com",
      "x\rBcc: victim@example.com",
      "x\u0000",
    ]
    for (const value of injections) {
      expect(() => buildMessage({ ...MAIL, subject: value }, { now: AT, messageId: "a" })).toThrow(MailHeaderRefused)
      expect(() => buildMessage({ ...MAIL, from: `console@example.com${value}` }, { now: AT, messageId: "a" })).toThrow(
        MailHeaderRefused,
      )
      expect(() =>
        buildMessage({ ...MAIL, replyTo: `security@example.com${value}` }, { now: AT, messageId: "a" }),
      ).toThrow(MailHeaderRefused)
      expect(() => buildMessage({ ...MAIL, to: [`admin@example.com${value}`] }, { now: AT, messageId: "a" })).toThrow(
        MailHeaderRefused,
      )
      expect(() => buildMessage(MAIL, { now: AT, messageId: `a${value}` })).toThrow(MailHeaderRefused)
    }
  })

  it("refuses an address that carries a list, name or angle bracket", () => {
    for (const address of [
      "a@example.com, b@example.com",
      "Name <a@example.com>",
      "a@example.com>",
      "<a@example.com",
    ]) {
      expect(() => buildMessage({ ...MAIL, to: [address] }, { now: AT, messageId: "a" })).toThrow(MailHeaderRefused)
    }
  })

  it("names the refused field but never its value", () => {
    try {
      buildMessage({ ...MAIL, subject: "secret-subject\r\nBcc: victim@example.com" }, { now: AT, messageId: "a" })
      throw new Error("expected a refusal")
    } catch (error) {
      expect(error).toBeInstanceOf(MailHeaderRefused)
      expect((error as Error).message).toContain("Subject")
      expect((error as Error).message).not.toContain("secret-subject")
      expect((error as Error).message).not.toContain("victim")
    }
  })
})

describe("dotStuff", () => {
  it("doubles a leading dot on every line so the body cannot end the DATA phase early", () => {
    expect(dotStuff(".\r\nok\r\n..two\r\n")).toBe("..\r\nok\r\n...two\r\n")
    expect(dotStuff("no dots\r\n")).toBe("no dots\r\n")
  })
})
