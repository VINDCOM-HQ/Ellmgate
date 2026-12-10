import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

import {
  createCertificateAuthority,
  issueLeafCertificate,
  validFor,
  type PkiIdentity,
} from "@vindcom/platform-core/testing/test-pki"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { createMailLimits } from "./mail-limits"
import { sendMail, type MailLog, type MailSenderDeps } from "./mail-sender"
import { SmtpFailure, sendSmtp } from "./smtp-client"
import type { MailTransportConfig } from "./mail-settings-store"
import { startFakeSmtp, type FakeSmtpServer } from "./smtp-fake-server.test-support"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const HOUR = 60 * 60 * 1000
const SUBJECT = "Ellmgate canary token tripped"
const TEXT = "A canary token tripped on the gateway."

const TRANSPORT: MailTransportConfig = {
  host: "localhost",
  port: 0,
  security: "starttls",
  username: "ellmgate-console",
  password: "fake-relay-password-91b2",
  fromAddress: "console@example.com",
  replyTo: null,
}

type Logged = { readonly level: "info" | "warn"; readonly message: string; readonly fields: Record<string, unknown> }

function harness(overrides: Partial<MailSenderDeps> = {}) {
  const logged: Logged[] = []
  const delivered: Array<{ readonly recipients: readonly string[]; readonly data: string }> = []
  const log: MailLog = {
    info: (message, fields) => logged.push({ level: "info", message, fields }),
    warn: (message, fields) => logged.push({ level: "warn", message, fields }),
  }
  const limits = createMailLimits(null)
  const deps: MailSenderDeps = {
    transport: async () => TRANSPORT,
    limits: async () => limits,
    deliver: async (_target, envelope) => {
      delivered.push({ recipients: envelope.recipients, data: envelope.data })
      return { accepted: envelope.recipients.length }
    },
    clientName: () => "console.example.com",
    now: () => new Date("2026-11-28T03:04:05.000Z"),
    messageId: () => "message-1",
    log,
    ...overrides,
  }
  return { deps, logged, delivered }
}

const MESSAGE = { to: ["admin@example.com", "second@example.com"], subject: SUBJECT, text: TEXT }

describe("sendMail", () => {
  it("sends a valid message and logs only the purpose, recipient count and outcome", async () => {
    const run = harness()
    expect(await sendMail(TENANT, "canary", MESSAGE, run.deps)).toEqual({ status: "sent", recipients: 2 })
    expect(run.delivered.map((entry) => entry.recipients)).toEqual([["admin@example.com", "second@example.com"]])
    expect(run.logged).toEqual([
      { level: "info", message: "outbound mail sent", fields: { purpose: "canary", recipients: 2 } },
    ])
    const text = JSON.stringify(run.logged)
    for (const secret of ["@", SUBJECT, TEXT, TRANSPORT.password ?? "", TRANSPORT.host])
      expect(text).not.toContain(secret)
  })

  it("answers not_configured without connecting when mail is not set up", async () => {
    const run = harness({ transport: async () => null })
    expect(await sendMail(TENANT, "test", MESSAGE, run.deps)).toEqual({ status: "not_configured" })
    expect(run.delivered).toEqual([])
    expect(run.logged[0]?.fields).toEqual({ purpose: "test", recipients: 2, outcome: "not_configured" })
  })

  it("caps recipients and refuses header injection before reaching the server", async () => {
    const run = harness()
    const tooMany = Array.from({ length: MailSettings.LIMITS.recipientsMax + 1 }, (_, i) => `admin${i}@example.com`)
    for (const message of [
      { ...MESSAGE, to: tooMany },
      { ...MESSAGE, to: [] },
      { ...MESSAGE, subject: `${SUBJECT}\r\nBcc: victim@example.com` },
      { ...MESSAGE, to: ["admin@example.com\r\nBcc: victim@example.com"] },
      { ...MESSAGE, text: "bad\u0000body" },
    ]) {
      expect(await sendMail(TENANT, "test", message, run.deps)).toEqual({ status: "invalid" })
    }
    expect(run.delivered).toEqual([])
    expect(JSON.stringify(run.logged)).not.toContain("victim")
  })

  it("refuses a stored from address that would inject a header", async () => {
    const run = harness({
      transport: async () => ({ ...TRANSPORT, fromAddress: "console@example.com\r\nBcc: victim@example.com" }),
    })
    expect(await sendMail(TENANT, "canary", MESSAGE, run.deps)).toEqual({ status: "invalid" })
    expect(run.delivered).toEqual([])
  })

  it("sends Shadow AI alerts from their own budget, leaving canary email untouched", async () => {
    const run = harness()
    const alerts = await Promise.all(Array.from({ length: 11 }, () => sendMail(TENANT, "shadow_ai", MESSAGE, run.deps)))
    expect(alerts.filter((outcome) => outcome.status === "sent")).toHaveLength(10)
    expect(alerts.at(-1)).toMatchObject({ status: "rate_limited" })
    expect(await sendMail(TENANT, "canary", MESSAGE, run.deps)).toMatchObject({ status: "sent" })
  })

  it("rate limits sends per tenant", async () => {
    const run = harness()
    const outcomes = await Promise.all(Array.from({ length: 31 }, () => sendMail(TENANT, "canary", MESSAGE, run.deps)))
    expect(outcomes.filter((outcome) => outcome.status === "sent")).toHaveLength(30)
    expect(outcomes.at(-1)).toMatchObject({ status: "rate_limited" })
    expect(run.delivered).toHaveLength(30)
  })

  it("reports an SMTP failure by kind and whether it is worth retrying", async () => {
    const deferred = harness({ deliver: async () => Promise.reject(new SmtpFailure("deferred", 451)) })
    expect(await sendMail(TENANT, "canary", MESSAGE, deferred.deps)).toEqual({
      status: "failed",
      failure: "deferred",
      transient: true,
    })
    const auth = harness({ deliver: async () => Promise.reject(new SmtpFailure("auth_failed", 535)) })
    expect(await sendMail(TENANT, "canary", MESSAGE, auth.deps)).toEqual({
      status: "failed",
      failure: "auth_failed",
      transient: false,
    })
    expect(auth.logged[0]).toEqual({
      level: "warn",
      message: "outbound mail not sent",
      fields: { purpose: "canary", recipients: 2, outcome: "auth_failed" },
    })
    const unexpected = harness({ deliver: async () => Promise.reject(new Error("boom admin@example.com")) })
    expect(await sendMail(TENANT, "canary", MESSAGE, unexpected.deps)).toEqual({
      status: "failed",
      failure: "protocol_error",
      transient: false,
    })
    expect(JSON.stringify(unexpected.logged)).not.toContain("admin@example.com")
  })
})

describe("sendMail through the fake SMTP server", () => {
  let authority: PkiIdentity
  let server: FakeSmtpServer

  beforeAll(async () => {
    authority = await createCertificateAuthority("Mail sender test CA", validFor(HOUR))
    const leaf = await issueLeafCertificate({
      name: "localhost",
      issuer: authority,
      subjectAltNames: [{ type: "dns", value: "localhost" }],
      validity: validFor(HOUR),
    })
    server = await startFakeSmtp({
      mode: "starttls",
      certPem: leaf.certPem,
      keyPem: leaf.keyPem,
      credentials: { username: TRANSPORT.username ?? "", password: TRANSPORT.password ?? "" },
    })
  })

  afterAll(async () => {
    await server.close()
  })

  it("delivers a plain-text message with safe headers over STARTTLS", async () => {
    const run = harness({
      transport: async () => ({ ...TRANSPORT, port: server.port, replyTo: "security@example.com" }),
      deliver: (target, envelope) => sendSmtp({ ...target, ca: [authority.certPem], timeoutMs: 5_000 }, envelope),
    })
    expect(await sendMail(TENANT, "test", { ...MESSAGE, text: "Line one\n.Line two" }, run.deps)).toEqual({
      status: "sent",
      recipients: 2,
    })
    const [message] = server.sessions.flatMap((session) => session.messages)
    expect(message?.encrypted).toBe(true)
    expect(message?.recipients).toEqual(["admin@example.com", "second@example.com"])
    const [head = "", body = ""] = (message?.data ?? "").split("\r\n\r\n")
    expect(head.split("\r\n")).toContain(`Subject: ${SUBJECT}`)
    expect(head.split("\r\n")).toContain("Reply-To: security@example.com")
    expect(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("Line one\r\n.Line two\r\n")
  })
})
