import net from "node:net"
import tls from "node:tls"

export type FakeSmtpMode = "starttls" | "tls" | "plain"

export type FakeSmtpOptions = {
  readonly mode: FakeSmtpMode
  readonly certPem: string
  readonly keyPem: string
  readonly maxTlsVersion?: tls.SecureVersion
  readonly credentials?: { readonly username: string; readonly password: string }
  readonly advertiseAuth?: boolean
  readonly rcptReply?: string
  readonly starttlsReply?: string
  readonly injectAfterStarttls?: string
  readonly silent?: boolean
}

export type FakeSmtpCommand = { readonly verb: string; readonly encrypted: boolean }

export type FakeSmtpMessage = {
  readonly from: string
  readonly recipients: readonly string[]
  readonly data: string
  readonly encrypted: boolean
}

export type FakeSmtpSession = {
  readonly commands: FakeSmtpCommand[]
  readonly messages: FakeSmtpMessage[]
  readonly authenticated: boolean[]
}

export type FakeSmtpServer = {
  readonly port: number
  readonly sessions: FakeSmtpSession[]
  readonly close: () => Promise<void>
}

type Transaction = { from: string; recipients: string[] }

type Conversation = {
  readonly options: FakeSmtpOptions
  readonly session: FakeSmtpSession
  readonly upgrade: (raw: net.Socket) => void
}

function decodePlain(payload: string): { username: string; password: string } {
  const [, username = "", password = ""] = Buffer.from(payload, "base64").toString("utf8").split("\u0000")
  return { username, password }
}

function capabilities(options: FakeSmtpOptions, encrypted: boolean): string[] {
  const offerStartTls = options.mode === "starttls" && !encrypted
  const offerAuth = options.advertiseAuth !== false && (encrypted || options.mode === "plain")
  return [
    "fake.smtp.test",
    "PIPELINING",
    ...(offerStartTls ? ["STARTTLS"] : []),
    ...(offerAuth ? ["AUTH PLAIN LOGIN"] : []),
  ]
}

function ehloReply(lines: readonly string[]): string {
  return lines.map((line, index) => `250${index === lines.length - 1 ? " " : "-"}${line}\r\n`).join("")
}

function serve(socket: net.Socket, encrypted: boolean, conversation: Conversation): void {
  const { options, session } = conversation
  let buffer = ""
  let inData = false
  let dataLines: string[] = []
  let transaction: Transaction = { from: "", recipients: [] }

  const accepts = (username: string, password: string): boolean =>
    options.credentials !== undefined &&
    options.credentials.username === username &&
    options.credentials.password === password

  const finishAuth = (ok: boolean): void => {
    session.authenticated.push(ok)
    socket.write(ok ? "235 2.7.0 Authentication successful\r\n" : "535 5.7.8 Authentication credentials invalid\r\n")
  }

  let loginStage: "none" | "username" | "password" = "none"
  let loginUser = ""

  const handle = (line: string): boolean => {
    if (inData) {
      if (line === ".") {
        inData = false
        session.messages.push({ ...transaction, data: dataLines.join("\r\n"), encrypted })
        dataLines = []
        socket.write("250 2.0.0 Queued\r\n")
      } else {
        dataLines.push(line.startsWith("..") ? line.slice(1) : line)
      }
      return true
    }
    if (loginStage === "username") {
      loginUser = Buffer.from(line, "base64").toString("utf8")
      loginStage = "password"
      socket.write("334 UGFzc3dvcmQ6\r\n")
      return true
    }
    if (loginStage === "password") {
      loginStage = "none"
      finishAuth(accepts(loginUser, Buffer.from(line, "base64").toString("utf8")))
      return true
    }
    const verb = line.split(" ")[0]?.toUpperCase() ?? ""
    session.commands.push({ verb, encrypted })
    if (verb === "EHLO" || verb === "HELO") {
      socket.write(ehloReply(capabilities(options, encrypted)))
    } else if (verb === "STARTTLS") {
      socket.write(`${options.starttlsReply ?? "220 2.0.0 Ready to start TLS"}\r\n${options.injectAfterStarttls ?? ""}`)
      if (!(options.starttlsReply ?? "220").startsWith("220")) return true
      socket.removeAllListeners("data")
      conversation.upgrade(socket)
      return false
    } else if (verb === "AUTH") {
      const [, mechanism = "", initial] = line.split(" ")
      if (mechanism.toUpperCase() === "PLAIN" && initial) {
        const { username, password } = decodePlain(initial)
        finishAuth(accepts(username, password))
      } else if (mechanism.toUpperCase() === "LOGIN") {
        loginStage = "username"
        socket.write("334 VXNlcm5hbWU6\r\n")
      } else {
        socket.write("504 5.5.4 Unrecognised authentication type\r\n")
      }
    } else if (verb === "MAIL") {
      transaction = { from: line.slice(line.indexOf("<") + 1, line.lastIndexOf(">")), recipients: [] }
      socket.write("250 2.1.0 Ok\r\n")
    } else if (verb === "RCPT") {
      const reply = options.rcptReply ?? "250 2.1.5 Ok"
      if (reply.startsWith("250")) {
        transaction = {
          ...transaction,
          recipients: [...transaction.recipients, line.slice(line.indexOf("<") + 1, line.lastIndexOf(">"))],
        }
      }
      socket.write(`${reply}\r\n`)
    } else if (verb === "DATA") {
      inData = true
      socket.write("354 End data with <CR><LF>.<CR><LF>\r\n")
    } else if (verb === "QUIT") {
      socket.end("221 2.0.0 Bye\r\n")
    } else if (verb === "RSET" || verb === "NOOP") {
      socket.write("250 2.0.0 Ok\r\n")
    } else {
      socket.write("502 5.5.2 Command not recognised\r\n")
    }
    return true
  }

  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8")
    let end = buffer.indexOf("\r\n")
    while (end >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (!handle(line)) return
      end = buffer.indexOf("\r\n")
    }
  })
  socket.on("error", () => undefined)
}

function tlsOptions(options: FakeSmtpOptions): tls.TlsOptions {
  return {
    cert: options.certPem,
    key: options.keyPem,
    ...(options.maxTlsVersion ? { minVersion: "TLSv1" as const, maxVersion: options.maxTlsVersion } : {}),
  }
}

export async function startFakeSmtp(options: FakeSmtpOptions): Promise<FakeSmtpServer> {
  const sessions: FakeSmtpSession[] = []
  const sockets = new Set<net.Socket>()

  const begin = (socket: net.Socket, encrypted: boolean): void => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    const session: FakeSmtpSession = { commands: [], messages: [], authenticated: [] }
    sessions.push(session)
    if (options.silent) return
    const conversation: Conversation = {
      options,
      session,
      upgrade: (raw) => {
        const secure = new tls.TLSSocket(raw, { isServer: true, ...tlsOptions(options) })
        sockets.add(secure)
        serve(secure, true, conversation)
      },
    }
    serve(socket, encrypted, conversation)
    socket.write("220 fake.smtp.test ESMTP ready\r\n")
  }

  const server =
    options.mode === "tls"
      ? tls.createServer(tlsOptions(options), (socket) => begin(socket, true))
      : net.createServer((socket) => begin(socket, false))
  server.on("tlsClientError", () => undefined)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("fake SMTP server has no port")

  return {
    port: address.port,
    sessions,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
