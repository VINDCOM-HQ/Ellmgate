import { afterEach, beforeAll, describe, expect, it } from "bun:test"
import net from "node:net"
import {
  createCertificateAuthority,
  issueLeafCertificate,
  validFor,
  type PkiIdentity,
} from "@vindcom/platform-core/testing/test-pki"
import { SmtpFailure, sendSmtp, type SmtpEnvelope, type SmtpTarget } from "./smtp-client"
import { startFakeSmtp, type FakeSmtpOptions, type FakeSmtpServer } from "./smtp-fake-server.test-support"

const USERNAME = "ellmgate-console"
const PASSWORD = "fake-relay-password-7c1e"
const HOUR = 60 * 60 * 1000

let authority: PkiIdentity
let leaf: PkiIdentity
let wrongName: PkiIdentity
let untrusted: PkiIdentity
let servers: FakeSmtpServer[] = []

beforeAll(async () => {
  authority = await createCertificateAuthority("Fake SMTP test CA", validFor(HOUR))
  leaf = await issueLeafCertificate({
    name: "localhost",
    issuer: authority,
    subjectAltNames: [{ type: "dns", value: "localhost" }],
    validity: validFor(HOUR),
  })
  wrongName = await issueLeafCertificate({
    name: "other.test",
    issuer: authority,
    subjectAltNames: [{ type: "dns", value: "other.test" }],
    validity: validFor(HOUR),
  })
  const stranger = await createCertificateAuthority("Unknown CA", validFor(HOUR))
  untrusted = await issueLeafCertificate({
    name: "localhost",
    issuer: stranger,
    subjectAltNames: [{ type: "dns", value: "localhost" }],
    validity: validFor(HOUR),
  })
})

afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()))
  servers = []
})

async function fake(options: Partial<FakeSmtpOptions> & Pick<FakeSmtpOptions, "mode">): Promise<FakeSmtpServer> {
  const server = await startFakeSmtp({
    certPem: leaf.certPem,
    keyPem: leaf.keyPem,
    credentials: { username: USERNAME, password: PASSWORD },
    ...options,
  })
  servers = [...servers, server]
  return server
}

function target(server: FakeSmtpServer, overrides: Partial<SmtpTarget> = {}): SmtpTarget {
  return {
    host: "localhost",
    port: server.port,
    security: "starttls",
    username: USERNAME,
    password: PASSWORD,
    clientName: "console.test",
    ca: [authority.certPem],
    timeoutMs: 5_000,
    ...overrides,
  }
}

const ENVELOPE: SmtpEnvelope = {
  from: "console@example.com",
  recipients: ["admin@example.com", "second@example.com"],
  data: "Subject: hi\r\n\r\n.dot line\r\nbody\r\n",
}

async function failure(run: () => Promise<unknown>): Promise<SmtpFailure> {
  try {
    await run()
  } catch (error) {
    if (error instanceof SmtpFailure) return error
    throw error
  }
  throw new Error("expected an SMTP failure")
}

function verbs(server: FakeSmtpServer): string[] {
  return server.sessions.flatMap((session) => session.commands.map((command) => command.verb))
}

describe("sendSmtp over STARTTLS", () => {
  it("upgrades to TLS before signing in and delivers the message to every recipient", async () => {
    const server = await fake({ mode: "starttls" })
    expect(await sendSmtp(target(server), ENVELOPE)).toEqual({ accepted: 2 })
    const [session] = server.sessions
    expect(verbs(server)).toEqual(["EHLO", "STARTTLS", "EHLO", "AUTH", "MAIL", "RCPT", "RCPT", "DATA", "QUIT"])
    expect(session?.commands.filter((command) => command.verb === "AUTH").every((command) => command.encrypted)).toBe(
      true,
    )
    expect(session?.authenticated).toEqual([true])
    expect(session?.messages).toEqual([
      {
        from: "console@example.com",
        recipients: ["admin@example.com", "second@example.com"],
        data: "Subject: hi\r\n\r\n.dot line\r\nbody",
        encrypted: true,
      },
    ])
  })

  it("refuses a server that does not offer STARTTLS and never sends the password in plain text", async () => {
    const server = await fake({ mode: "plain" })
    const refused = await failure(() => sendSmtp(target(server), ENVELOPE))
    expect(refused.kind).toBe("tls_failed")
    expect(refused.transient).toBe(false)
    expect(verbs(server)).toEqual(["EHLO"])
  })

  it("refuses a STARTTLS that the server declines", async () => {
    const server = await fake({ mode: "starttls", starttlsReply: "454 4.7.0 TLS not available" })
    expect((await failure(() => sendSmtp(target(server), ENVELOPE))).kind).toBe("tls_failed")
    expect(verbs(server)).not.toContain("AUTH")
  })

  it("refuses plain-text replies injected after the STARTTLS answer", async () => {
    const server = await fake({ mode: "starttls", injectAfterStarttls: "250 injected\r\n" })
    expect((await failure(() => sendSmtp(target(server), ENVELOPE))).kind).toBe("protocol_error")
    expect(verbs(server)).toEqual(["EHLO", "STARTTLS"])
  })

  it("refuses a server that only speaks TLS 1.1", async () => {
    const server = await fake({ mode: "starttls", maxTlsVersion: "TLSv1.1" })
    expect((await failure(() => sendSmtp(target(server), ENVELOPE))).kind).toBe("tls_failed")
    expect(verbs(server)).not.toContain("AUTH")
  })
})

describe("sendSmtp over implicit TLS", () => {
  it("delivers over a TLS connection from the first byte", async () => {
    const server = await fake({ mode: "tls" })
    expect(await sendSmtp(target(server, { security: "tls" }), ENVELOPE)).toEqual({ accepted: 2 })
    expect(verbs(server)).toEqual(["EHLO", "AUTH", "MAIL", "RCPT", "RCPT", "DATA", "QUIT"])
    expect(server.sessions[0]?.messages[0]?.encrypted).toBe(true)
  })

  it("refuses a server that only speaks TLS 1.1", async () => {
    const server = await fake({ mode: "tls", maxTlsVersion: "TLSv1.1" })
    expect((await failure(() => sendSmtp(target(server, { security: "tls" }), ENVELOPE))).kind).toBe("tls_failed")
    expect(verbs(server)).toEqual([])
  })
})

describe("sendSmtp certificate verification", () => {
  it("refuses a certificate from an authority it does not trust", async () => {
    const server = await fake({ mode: "tls", certPem: untrusted.certPem, keyPem: untrusted.keyPem })
    expect((await failure(() => sendSmtp(target(server, { security: "tls" }), ENVELOPE))).kind).toBe("tls_failed")
    expect(verbs(server)).toEqual([])
  })

  it("refuses a trusted certificate issued for another host name", async () => {
    const server = await fake({ mode: "starttls", certPem: wrongName.certPem, keyPem: wrongName.keyPem })
    expect((await failure(() => sendSmtp(target(server), ENVELOPE))).kind).toBe("tls_failed")
    expect(verbs(server)).not.toContain("AUTH")
  })

  it("uses the system trust store when no authority is given, so a private test CA is refused", async () => {
    const server = await fake({ mode: "tls" })
    const { ca: _ignored, ...withoutCa } = target(server, { security: "tls" })
    expect((await failure(() => sendSmtp(withoutCa, ENVELOPE))).kind).toBe("tls_failed")
  })
})

describe("sendSmtp failures", () => {
  it("reports a refused password as auth_failed, not transient", async () => {
    const server = await fake({ mode: "starttls" })
    const refused = await failure(() => sendSmtp(target(server, { password: "wrong-password" }), ENVELOPE))
    expect(refused.kind).toBe("auth_failed")
    expect(refused.transient).toBe(false)
    expect(verbs(server)).not.toContain("MAIL")
  })

  it("reports a server that offers no sign-in as auth_failed when credentials are set", async () => {
    const server = await fake({ mode: "starttls", advertiseAuth: false })
    expect((await failure(() => sendSmtp(target(server), ENVELOPE))).kind).toBe("auth_failed")
  })

  it("sends without signing in when no credentials are set", async () => {
    const server = await fake({ mode: "starttls", advertiseAuth: false })
    expect(await sendSmtp(target(server, { username: null, password: null }), ENVELOPE)).toEqual({ accepted: 2 })
    expect(verbs(server)).not.toContain("AUTH")
  })

  it("tells a permanent refusal from a temporary one", async () => {
    const permanent = await fake({ mode: "starttls", rcptReply: "550 5.1.1 No such user" })
    const rejected = await failure(() => sendSmtp(target(permanent), ENVELOPE))
    expect([rejected.kind, rejected.transient, rejected.replyCode]).toEqual(["rejected", false, 550])
    const temporary = await fake({ mode: "starttls", rcptReply: "451 4.3.0 Try again later" })
    const deferred = await failure(() => sendSmtp(target(temporary), ENVELOPE))
    expect([deferred.kind, deferred.transient, deferred.replyCode]).toEqual(["deferred", true, 451])
  })

  it("times out a server that never greets", async () => {
    const server = await fake({ mode: "starttls", silent: true })
    const timedOut = await failure(() => sendSmtp(target(server, { timeoutMs: 300 }), ENVELOPE))
    expect([timedOut.kind, timedOut.transient]).toEqual(["timeout", true])
  })

  it("reports a closed port as a transient connection failure", async () => {
    const probe = net.createServer()
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()))
    const address = probe.address() as net.AddressInfo
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    const refused = await failure(() =>
      sendSmtp({ ...target({ port: address.port, sessions: [], close: async () => {} }), host: "127.0.0.1" }, ENVELOPE),
    )
    expect([refused.kind, refused.transient]).toEqual(["connection_failed", true])
  })

  it("refuses an envelope address with a line break before connecting", async () => {
    const server = await fake({ mode: "starttls" })
    for (const envelope of [
      { ...ENVELOPE, from: "console@example.com>\r\nRCPT TO:<victim@example.com" },
      { ...ENVELOPE, recipients: ["admin@example.com\r\nRSET"] },
    ]) {
      await expect(sendSmtp(target(server), envelope)).rejects.toThrow()
    }
    expect(server.sessions).toEqual([])
  })

  it("never puts the password, the server reply text or an address in the failure message", async () => {
    const server = await fake({ mode: "starttls", rcptReply: "550 5.1.1 admin@example.com unknown" })
    const rejected = await failure(() => sendSmtp(target(server), ENVELOPE))
    expect(rejected.message).not.toContain("admin@example.com")
    expect(rejected.message).not.toContain(PASSWORD)
    expect(rejected.message).not.toContain("unknown")
  })
})
