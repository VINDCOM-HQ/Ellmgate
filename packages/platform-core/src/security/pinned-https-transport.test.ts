import { beforeAll, describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createPinnedLookup, pinnedHttpsTransport, type PinnedConnection } from "./pinned-https-transport"
import { createCertificateAuthority, validFor } from "../testing/test-pki"

const PINNED_HOST = "pinned.test"
const LOOPBACK = "127.0.0.1"

interface Certificate {
  readonly certPath: string
  readonly keyPath: string
  readonly cert: string
  readonly key: string
}

const CERTIFICATE_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000

async function issueCertificate(): Promise<Certificate> {
  const dir = mkdtempSync(join(tmpdir(), "pinned-transport-"))
  const identity = await createCertificateAuthority(PINNED_HOST, validFor(CERTIFICATE_LIFETIME_MS), [
    { type: "dns", value: PINNED_HOST },
  ])
  const certPath = join(dir, "cert.pem")
  const keyPath = join(dir, "key.pem")
  writeFileSync(certPath, identity.certPem)
  writeFileSync(keyPath, identity.keyPem, { mode: 0o600 })
  return { certPath, keyPath, cert: identity.certPem, key: identity.keyPem }
}

interface RecordedRequest {
  readonly method: string
  readonly url: string
  readonly host: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: string
}

type Responder = (request: RecordedRequest) => {
  readonly status: number
  readonly headers?: Readonly<Record<string, string | readonly string[]>>
  readonly body?: string
}

interface TestServer {
  readonly port: number
  readonly requests: readonly RecordedRequest[]
  readonly connectionCount: () => number
  readonly close: () => Promise<void>
}

async function startServer(certificate: Certificate, responder: Responder): Promise<TestServer> {
  const requests: RecordedRequest[] = []
  let connections = 0

  const server: Server = createServer({ cert: certificate.cert, key: certificate.key }, (request, response) => {
    const chunks: Uint8Array[] = []
    request.on("data", (chunk: Uint8Array) => chunks.push(chunk))
    request.on("end", () => {
      const recorded: RecordedRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        host: String(request.headers.host ?? ""),
        headers: { ...request.headers },
        body: Buffer.concat(chunks).toString("utf8"),
      }
      requests.push(recorded)
      const reply = responder(recorded)
      response.writeHead(reply.status, reply.headers as Record<string, string | string[]>)
      response.end(reply.body ?? "")
    })
  })

  server.on("connection", () => {
    connections += 1
  })

  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve))

  return {
    port: (server.address() as AddressInfo).port,
    requests,
    connectionCount: () => connections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function pinTo(): PinnedConnection {
  return { hostname: PINNED_HOST, address: LOOPBACK, family: 4 }
}

const INSECURE_TLS = { minVersion: "TLSv1.2", rejectUnauthorized: false } as const

let certificate: Certificate

beforeAll(async () => {
  certificate = await issueCertificate()
})

describe("pinnedHttpsTransport", () => {
  it("keeps the host name in the request URL while connecting to the pinned address", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "{}" }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/rpc?q=1`,
        init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(response.status).toBe(200)
      expect(server.requests[0]?.url).toBe("/rpc?q=1")
      expect(server.requests[0]?.host).toBe(`${PINNED_HOST}:${server.port}`)
      expect(server.requests[0]?.host).not.toContain(LOOPBACK)
    } finally {
      await server.close()
    }
  })

  it("never reuses a pooled connection across requests, so a pin cannot be bypassed", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "{}" }))
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await pinnedHttpsTransport({
          url: `https://${PINNED_HOST}:${server.port}/rpc`,
          init: { method: "GET" },
          connection: pinTo(),
          tls: INSECURE_TLS,
        })
        await response.text()
      }

      expect(server.requests.length).toBe(2)
      expect(server.connectionCount()).toBe(2)
    } finally {
      await server.close()
    }
  })

  it("maps the status, status text, headers and repeated set-cookie values", async () => {
    const server = await startServer(certificate, () => ({
      status: 201,
      headers: { "x-trace": "abc", "set-cookie": ["a=1", "b=2"] },
      body: "created",
    }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "POST", body: "{}" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(response.status).toBe(201)
      expect(response.headers.get("x-trace")).toBe("abc")
      expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"])
      expect(await response.text()).toBe("created")
    } finally {
      await server.close()
    }
  })

  it("returns a null body for a status that forbids one", async () => {
    const server = await startServer(certificate, () => ({ status: 204 }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "DELETE" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(response.status).toBe(204)
      expect(response.body).toBeNull()
    } finally {
      await server.close()
    }
  })

  it("returns a redirect without following it", async () => {
    const server = await startServer(certificate, () => ({
      status: 302,
      headers: { location: "https://elsewhere.test/next" },
    }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "GET" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(response.status).toBe(302)
      expect(response.headers.get("location")).toBe("https://elsewhere.test/next")
      expect(server.requests.length).toBe(1)
    } finally {
      await server.close()
    }
  })

  it("sends the request body with a declared content length", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "ok" }))
    try {
      await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "POST", headers: { "content-type": "application/json" }, body: '{"hello":"world"}' },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(server.requests[0]?.body).toBe('{"hello":"world"}')
      expect(server.requests[0]?.headers["content-length"]).toBe("17")
      expect(server.requests[0]?.headers["content-type"]).toBe("application/json")
    } finally {
      await server.close()
    }
  })

  it("asks the server not to compress the response", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "ok" }))
    try {
      await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "GET" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect(server.requests[0]?.headers["accept-encoding"]).toBe("identity")
    } finally {
      await server.close()
    }
  })

  it("streams a large body through without truncating it", async () => {
    const payload = "x".repeat(600_000)
    const server = await startServer(certificate, () => ({ status: 200, body: payload }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "GET" },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })

      expect((await response.text()).length).toBe(payload.length)
    } finally {
      await server.close()
    }
  })

  it("rejects with the abort reason when the signal fires", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "ok" }))
    try {
      const controller = new AbortController()
      const pending = pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${server.port}/`,
        init: { method: "GET", signal: controller.signal },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"))

      await expect(pending).rejects.toMatchObject({ name: "TimeoutError" })
    } finally {
      await server.close()
    }
  })

  it("errors the body stream when the signal fires after the response has started", async () => {
    const server: Server = createServer({ cert: certificate.cert, key: certificate.key }, (_request, response) => {
      response.writeHead(200, { "content-type": "text/plain" })
      response.write("partial\n")
    })
    await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const controller = new AbortController()
      const response = await pinnedHttpsTransport({
        url: `https://${PINNED_HOST}:${port}/`,
        init: { method: "GET", signal: controller.signal },
        connection: pinTo(),
        tls: INSECURE_TLS,
      })
      const reader = response.body?.getReader()
      expect(reader).toBeDefined()
      const first = await reader?.read()
      expect(first?.done).toBe(false)
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"))

      await expect(reader?.read()).rejects.toMatchObject({ name: "TimeoutError" })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("connects without a pin when no connection is supplied", async () => {
    const server = await startServer(certificate, () => ({ status: 200, body: "ok" }))
    try {
      const response = await pinnedHttpsTransport({
        url: `https://localhost:${server.port}/`,
        init: { method: "GET" },
        tls: INSECURE_TLS,
      })

      expect(response.status).toBe(200)
      expect(server.requests[0]?.host).toBe(`localhost:${server.port}`)
    } finally {
      await server.close()
    }
  })
})

describe("createPinnedLookup", () => {
  const connection: PinnedConnection = { hostname: PINNED_HOST, address: "93.184.216.34", family: 4 }

  it("answers the pinned address in the all-addresses callback shape", () => {
    const lookup = createPinnedLookup(connection)
    let answer: unknown
    lookup(PINNED_HOST, { all: true }, (error, value) => {
      answer = error ?? value
    })

    expect(answer).toEqual([{ address: "93.184.216.34", family: 4 }])
  })

  it("answers the pinned address in the single-address callback shape", () => {
    const lookup = createPinnedLookup(connection)
    const received: unknown[] = []
    lookup(PINNED_HOST, { all: false }, (error, ...rest) => {
      received.push(error, ...rest)
    })

    expect(received).toEqual([null, "93.184.216.34", 4])
  })

  it("refuses to answer a lookup for any other host name", () => {
    const lookup = createPinnedLookup(connection)
    let failure: unknown
    lookup("attacker.test", { all: true }, (error) => {
      failure = error
    })

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).not.toContain("93.184.216.34")
  })
})

describe("pinnedHttpsTransport under Node", () => {
  let workspace: string

  beforeAll(() => {
    workspace = mkdtempSync(join(tmpdir(), "pinned-node-proof-"))
  })

  it("validates the certificate against the host name while connecting to the pinned address", () => {
    const modulePath = pathToFileURL(
      join(fileURLToPath(new URL(".", import.meta.url)), "pinned-https-transport.ts"),
    ).href
    const scriptPath = join(workspace, "proof.mjs")
    writeFileSync(scriptPath, NODE_PROOF_SCRIPT)

    const run = spawnSync("node", [scriptPath, certificate.certPath, certificate.keyPath, modulePath], {
      encoding: "utf8",
      env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate.certPath },
    })

    const line = run.stdout.split("\n").find((entry) => entry.startsWith("RESULT "))
    expect(line, `node proof produced no result. stdout=${run.stdout} stderr=${run.stderr}`).toBeDefined()

    const outcome = JSON.parse((line as string).slice("RESULT ".length)) as {
      runtime: string
      pinned: { ok: boolean; status?: number; host?: string; code?: string | null }
      ipSubstituted: { ok: boolean; status?: number; code?: string | null }
    }

    expect(outcome.runtime).toContain("v")
    expect(outcome.pinned.ok).toBe(true)
    expect(outcome.pinned.status).toBe(200)
    expect(outcome.pinned.host).toBe(PINNED_HOST)
    expect(outcome.ipSubstituted.ok).toBe(false)
    expect(outcome.ipSubstituted.code).toBe("ERR_TLS_CERT_ALTNAME_INVALID")
  }, 30_000)
})

const NODE_PROOF_SCRIPT = `
import { createServer } from "node:https"
import { readFileSync } from "node:fs"

const [certPath, keyPath, modulePath] = process.argv.slice(2)
const { pinnedHttpsTransport } = await import(modulePath)

const server = createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (request, response) => {
  const host = String(request.headers.host ?? "").split(":")[0]
  response.writeHead(200, { "content-type": "application/json" })
  response.end(JSON.stringify({ host }))
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const port = server.address().port

const codeOf = (error) => error?.cause?.code ?? error?.code ?? null
const outcome = { runtime: process.version }

try {
  const response = await pinnedHttpsTransport({
    url: "https://pinned.test:" + port + "/rpc",
    init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    connection: { hostname: "pinned.test", address: "127.0.0.1", family: 4 },
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
  })
  const document = await response.json()
  outcome.pinned = { ok: true, status: response.status, host: document.host }
} catch (error) {
  outcome.pinned = { ok: false, code: codeOf(error), message: String(error && error.message) }
}

try {
  const response = await fetch("https://127.0.0.1:" + port + "/rpc", {
    method: "POST",
    headers: { Host: "pinned.test:" + port, "content-type": "application/json" },
    body: "{}",
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true, serverName: "pinned.test" },
  })
  outcome.ipSubstituted = { ok: true, status: response.status }
} catch (error) {
  outcome.ipSubstituted = { ok: false, code: codeOf(error) }
}

server.close()
console.log("RESULT " + JSON.stringify(outcome))
process.exit(0)
`
