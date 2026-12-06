import net from "node:net"
import tls from "node:tls"
import { MailSettings } from "@vindcom/platform-core/schemas/mail-settings"
import { dotStuff, envelopeAddress } from "./smtp-message"

export type SmtpTarget = {
  readonly host: string
  readonly port: number
  readonly security: MailSettings.Security
  readonly username: string | null
  readonly password: string | null
  readonly clientName: string
  readonly ca?: readonly string[]
  readonly timeoutMs?: number
}

export type SmtpEnvelope = {
  readonly from: string
  readonly recipients: readonly string[]
  readonly data: string
}

export type SmtpDelivery = { readonly accepted: number }

export class SmtpFailure extends Error {
  readonly transient: boolean

  constructor(
    readonly kind: MailSettings.FailureKind,
    readonly replyCode: number | null = null,
  ) {
    super(replyCode === null ? `SMTP delivery failed (${kind})` : `SMTP delivery failed (${kind}, reply ${replyCode})`)
    this.name = "SmtpFailure"
    this.transient = MailSettings.TRANSIENT_FAILURES.has(kind)
  }
}

type Reply = { readonly code: number; readonly lines: readonly string[] }

type Channel = {
  readonly socket: net.Socket
  readonly read: () => Promise<Reply>
  readonly write: (text: string) => void
  readonly buffered: () => boolean
  readonly release: () => void
}

type Waiter = {
  readonly resolve: (reply: Reply) => void
  readonly reject: (error: SmtpFailure) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const DEFAULT_TIMEOUT_MS = 20_000
const QUIT_TIMEOUT_MS = 2_000
const MAX_LINE = 2_048
const MAX_REPLY_LINES = 64
const MINIMUM_TLS: tls.SecureVersion = "TLSv1.2"
const REPLY_LINE = /^(\d{3})(?:([ -])(.*))?$/
const ignoreError = (): void => undefined
const NETWORK_ERRORS: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
])

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : ""
}

function classify(error: unknown, during: "connect" | "tls"): SmtpFailure {
  if (error instanceof SmtpFailure) return error
  if (NETWORK_ERRORS.has(errorCode(error))) return new SmtpFailure("connection_failed")
  return new SmtpFailure(during === "tls" ? "tls_failed" : "connection_failed")
}

function replyFailure(code: number): SmtpFailure {
  if (code >= 500) return new SmtpFailure("rejected", code)
  if (code >= 400) return new SmtpFailure("deferred", code)
  return new SmtpFailure("protocol_error", code)
}

function openChannel(socket: net.Socket, timeoutMs: number): Channel {
  let buffer = ""
  let pendingLines: string[] = []
  let ready: Reply[] = []
  let waiter: Waiter | null = null
  let failure: SmtpFailure | null = null

  const deliver = (): void => {
    if (!waiter) return
    const current = waiter
    if (ready.length > 0) {
      const [next, ...rest] = ready
      ready = rest
      waiter = null
      clearTimeout(current.timer)
      if (next) current.resolve(next)
    } else if (failure) {
      waiter = null
      clearTimeout(current.timer)
      current.reject(failure)
    }
  }

  const fail = (error: SmtpFailure): void => {
    if (!failure) failure = error
    deliver()
  }

  const consumeLine = (line: string): void => {
    const match = REPLY_LINE.exec(line)
    if (!match) return fail(new SmtpFailure("protocol_error"))
    pendingLines = [...pendingLines, match[3] ?? ""]
    if (pendingLines.length > MAX_REPLY_LINES) return fail(new SmtpFailure("protocol_error"))
    if (match[2] === "-") return
    ready = [...ready, { code: Number(match[1]), lines: pendingLines }]
    pendingLines = []
  }

  const onData = (chunk: Buffer): void => {
    buffer += chunk.toString("latin1")
    let end = buffer.indexOf("\r\n")
    while (end >= 0 && !failure) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (line.length > MAX_LINE) fail(new SmtpFailure("protocol_error"))
      else consumeLine(line)
      end = buffer.indexOf("\r\n")
    }
    if (buffer.length > MAX_LINE) fail(new SmtpFailure("protocol_error"))
    deliver()
  }
  const onError = (error: unknown): void => fail(classify(error, socket instanceof tls.TLSSocket ? "tls" : "connect"))
  const onClose = (): void => fail(new SmtpFailure("connection_failed"))

  socket.on("data", onData)
  socket.on("error", onError)
  socket.on("close", onClose)

  return {
    socket,
    read: () =>
      new Promise<Reply>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null
          reject(new SmtpFailure("timeout"))
        }, timeoutMs)
        waiter = { resolve, reject, timer }
        deliver()
      }),
    write: (text) => {
      if (failure) throw failure
      socket.write(text)
    },
    buffered: () => ready.length > 0 || pendingLines.length > 0 || buffer.length > 0,
    release: () => {
      if (waiter) clearTimeout(waiter.timer)
      waiter = null
      socket.off("data", onData)
      socket.off("error", onError)
      socket.off("close", onClose)
      socket.on("error", ignoreError)
    },
  }
}

function connectPlain(target: SmtpTarget, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: target.host, port: target.port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new SmtpFailure("timeout"))
    }, timeoutMs)
    socket.once("connect", () => {
      clearTimeout(timer)
      socket.removeAllListeners("error")
      resolve(socket)
    })
    socket.once("error", (error) => {
      clearTimeout(timer)
      socket.destroy()
      reject(classify(error, "connect"))
    })
  })
}

function tlsConnectOptions(target: SmtpTarget, socket: net.Socket | undefined): tls.ConnectionOptions {
  return {
    host: target.host,
    ...(socket ? { socket } : { port: target.port }),
    ...(net.isIP(target.host) === 0 ? { servername: target.host } : {}),
    minVersion: MINIMUM_TLS,
    rejectUnauthorized: true,
    ...(target.ca ? { ca: [...target.ca] } : {}),
  }
}

function connectTls(target: SmtpTarget, timeoutMs: number, socket?: net.Socket): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect(tlsConnectOptions(target, socket))
    const timer = setTimeout(() => {
      secure.destroy()
      reject(new SmtpFailure("timeout"))
    }, timeoutMs)
    secure.once("secureConnect", () => {
      clearTimeout(timer)
      secure.removeAllListeners("error")
      if (!secure.authorized) {
        secure.destroy()
        reject(new SmtpFailure("tls_failed"))
        return
      }
      resolve(secure)
    })
    secure.once("error", (error) => {
      clearTimeout(timer)
      secure.destroy()
      reject(classify(error, "tls"))
    })
  })
}

async function expectReply(
  channel: Channel,
  accepted: readonly number[],
  refused: (code: number) => SmtpFailure = replyFailure,
): Promise<Reply> {
  const reply = await channel.read()
  if (!accepted.includes(reply.code)) throw refused(reply.code)
  return reply
}

async function command(
  channel: Channel,
  line: string,
  accepted: readonly number[],
  refused?: (code: number) => SmtpFailure,
): Promise<Reply> {
  channel.write(`${line}\r\n`)
  return expectReply(channel, accepted, refused)
}

function capabilitiesOf(reply: Reply): ReadonlySet<string> {
  return new Set(reply.lines.slice(1).map((line) => line.trim().toUpperCase()))
}

function authMechanisms(capabilities: ReadonlySet<string>): ReadonlySet<string> {
  const line = [...capabilities].find((entry) => entry.startsWith("AUTH ") || entry.startsWith("AUTH="))
  return new Set(line ? line.slice(5).split(/\s+/) : [])
}

function authRefusal(code: number): SmtpFailure {
  return code >= 400 && code < 500 ? new SmtpFailure("deferred", code) : new SmtpFailure("auth_failed", code)
}

function isEncrypted(socket: net.Socket): boolean {
  return socket instanceof tls.TLSSocket && socket.encrypted === true && socket.authorized
}

function base64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64")
}

async function authenticate(
  channel: Channel,
  capabilities: ReadonlySet<string>,
  username: string,
  password: string,
): Promise<void> {
  if (!isEncrypted(channel.socket)) throw new SmtpFailure("tls_failed")
  const mechanisms = authMechanisms(capabilities)
  if (mechanisms.has("PLAIN")) {
    await command(channel, `AUTH PLAIN ${base64(`\u0000${username}\u0000${password}`)}`, [235], authRefusal)
    return
  }
  if (mechanisms.has("LOGIN")) {
    await command(channel, "AUTH LOGIN", [334], authRefusal)
    await command(channel, base64(username), [334], authRefusal)
    await command(channel, base64(password), [235], authRefusal)
    return
  }
  throw new SmtpFailure("auth_failed")
}

async function startTls(channel: Channel, target: SmtpTarget, timeoutMs: number): Promise<Channel> {
  await command(channel, "STARTTLS", [220], (code) => new SmtpFailure("tls_failed", code))
  if (channel.buffered()) throw new SmtpFailure("protocol_error")
  channel.release()
  const secure = await connectTls(target, timeoutMs, channel.socket)
  return openChannel(secure, timeoutMs)
}

async function quit(channel: Channel): Promise<void> {
  try {
    channel.write("QUIT\r\n")
    const answered = channel.read().catch(() => undefined)
    await Promise.race([answered, new Promise((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS))])
  } catch {
    return
  }
}

async function converse(
  first: Channel,
  target: SmtpTarget,
  envelope: SmtpEnvelope,
  timeoutMs: number,
  track: (channel: Channel) => void,
): Promise<SmtpDelivery> {
  await expectReply(first, [220])
  const greeting = await command(first, `EHLO ${target.clientName}`, [250])
  let channel = first
  let capabilities = capabilitiesOf(greeting)
  if (target.security === "starttls") {
    if (!capabilities.has("STARTTLS")) throw new SmtpFailure("tls_failed")
    channel = await startTls(channel, target, timeoutMs)
    track(channel)
    capabilities = capabilitiesOf(await command(channel, `EHLO ${target.clientName}`, [250]))
  }
  if (!isEncrypted(channel.socket)) throw new SmtpFailure("tls_failed")
  if (target.username !== null && target.password !== null) {
    await authenticate(channel, capabilities, target.username, target.password)
  }
  await command(channel, `MAIL FROM:<${envelope.from}>`, [250])
  for (const recipient of envelope.recipients) {
    await command(channel, `RCPT TO:<${recipient}>`, [250, 251])
  }
  await command(channel, "DATA", [354])
  const data = envelope.data.endsWith("\r\n") ? envelope.data : `${envelope.data}\r\n`
  channel.write(`${dotStuff(data)}.\r\n`)
  await expectReply(channel, [250])
  await quit(channel)
  return { accepted: envelope.recipients.length }
}

function checkedEnvelope(envelope: SmtpEnvelope): SmtpEnvelope {
  return {
    from: envelopeAddress("MAIL FROM", envelope.from),
    recipients: envelope.recipients.map((recipient) => envelopeAddress("RCPT TO", recipient)),
    data: envelope.data,
  }
}

export async function sendSmtp(target: SmtpTarget, envelope: SmtpEnvelope): Promise<SmtpDelivery> {
  const checked = checkedEnvelope(envelope)
  if (checked.recipients.length === 0) throw new SmtpFailure("protocol_error")
  const timeoutMs = target.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const socket = target.security === "tls" ? await connectTls(target, timeoutMs) : await connectPlain(target, timeoutMs)
  let current = openChannel(socket, timeoutMs)
  try {
    return await converse(current, target, checked, timeoutMs, (next) => {
      current = next
    })
  } finally {
    current.release()
    current.socket.destroy()
    socket.destroy()
  }
}
