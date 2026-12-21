import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "@vindcom/platform-core/testing/test-pki"
import { nativeConsoleTls, readConsoleTlsOptions } from "./console-tls.mjs"

const HOST = "console.fixture.test"
const PUBLIC_URL = `https://${HOST}`
const scratch = createScratchDirSync("console-tls")
const path = (name: string) => join(scratch.path, `${name}.pem`)
const env = { ADMIN_CONSOLE_URL: PUBLIC_URL, TLS_CERT: path("server"), TLS_KEY: path("key"), TLS_CA: path("ca") }

beforeAll(async () => {
  const ca = await createCertificateAuthority("console fixture CA")
  const server = await issueLeafCertificate({
    name: HOST,
    issuer: ca,
    subjectAltNames: [{ type: "dns", value: HOST }],
    validity: validFor(86_400_000),
    extendedKeyUsages: ["serverAuth"],
  })
  writeFileSync(env.TLS_CERT, server.certPem)
  writeFileSync(env.TLS_KEY, server.keyPem, { mode: 0o600 })
  writeFileSync(env.TLS_CA, ca.certPem)
  writeFileSync(path("other-key"), ca.keyPem, { mode: 0o600 })
  writeFileSync(path("malformed"), "invalid certificate fixture")
})

afterAll(() => removeScratchDirSync(scratch))

function runProbe(env: Record<string, string>) {
  return Bun.spawn([process.execPath, "--no-env-file", fileURLToPath(new URL("./healthcheck.mjs", import.meta.url))], {
    env: { ADMIN_CONSOLE_DOTENV_DISABLED: "1", ...env },
    stdout: "ignore",
    stderr: "ignore",
  }).exited
}

describe("native Console TLS options", () => {
  it("uses HTTP only in explicit development with no TLS files", () => {
    expect(nativeConsoleTls({ ELLMGATE_ENV: "development", TLS_CERT: "", TLS_KEY: "", TLS_CA: "" })).toBeNull()
    expect(readConsoleTlsOptions(null)).toBeNull()
  })

  it.each([{ TLS_CERT: path("server") }, { TLS_KEY: path("key") }, { TLS_CA: path("ca") }])(
    "requires the complete certificate and key pair for %j",
    (settings) => expect(() => nativeConsoleTls(settings)).toThrow("requires both TLS_CERT and TLS_KEY"),
  )

  it("requires an HTTPS public Console identity", () => {
    expect(() => nativeConsoleTls({ ...env, ADMIN_CONSOLE_URL: `http://${HOST}` })).toThrow("HTTPS ADMIN_CONSOLE_URL")
  })

  it("validates an optional internal health hostname", () => {
    expect(nativeConsoleTls({ ...env, TLS_HEALTH_SERVER_NAME: "admin-console" })?.hostname).toBe("admin-console")
    expect(() => nativeConsoleTls({ ...env, TLS_HEALTH_SERVER_NAME: "admin-console:3000" })).toThrow(
      "TLS_HEALTH_SERVER_NAME must be a DNS hostname or an IP address",
    )
  })

  it("loads matching PEM files before creating a listener", () => {
    const options = readConsoleTlsOptions(nativeConsoleTls(env))
    expect(options?.minVersion).toBe("TLSv1.2")
    expect(options?.ca).toBeDefined()
  })

  it.each([
    ["TLS_CERT", "missing", "readable PEM file"],
    ["TLS_KEY", "missing", "readable PEM file"],
    ["TLS_CA", "missing", "readable PEM file"],
    ["TLS_CERT", "malformed", "valid PEM certificates"],
    ["TLS_CA", "malformed", "valid PEM certificates"],
    ["TLS_KEY", "malformed", "private key matching"],
    ["TLS_KEY", "other-key", "private key matching"],
  ])("rejects %s pointed at %s", (variable, file, message) => {
    expect(() => readConsoleTlsOptions(nativeConsoleTls({ ...env, [variable]: path(file) }))).toThrow(message)
  })

  it("makes the deployed entry point exit on incomplete TLS configuration", async () => {
    const run = Bun.spawn(
      [process.execPath, "--no-env-file", fileURLToPath(new URL("../server.js", import.meta.url))],
      {
        env: { ADMIN_CONSOLE_DOTENV_DISABLED: "1", TLS_CERT: env.TLS_CERT },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [code, stdout, stderr] = await Promise.all([run.exited, run.stdout.text(), run.stderr.text()])
    expect(code).toBe(1)
    expect(stdout + stderr).toContain("Native Console TLS requires both TLS_CERT and TLS_KEY.")
    expect(stdout + stderr).not.toContain("HTTP server listening")
  })
})

describe("Console health probe", () => {
  it("checks the HTTP backend without following redirects", async () => {
    let status = 200
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname !== "/health") return new Response(null, { status: 200 })
        return new Response(null, { status, headers: { Location: "/other" } })
      },
    })
    try {
      const settings = { ELLMGATE_ENV: "development", PORT: String(server.port) }
      expect(await runProbe(settings)).toBe(0)
      status = 302
      expect(await runProbe(settings)).toBe(1)
    } finally {
      server.stop(true)
    }
  })

  it("requires both the native TLS authority and expected certificate hostname", async () => {
    const options = readConsoleTlsOptions(nativeConsoleTls(env))
    if (!options) throw new Error("expected TLS fixture options")
    const server = createServer(options, (_request, response) => response.writeHead(200).end())
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const settings = { ...env, PORT: String((server.address() as AddressInfo).port) }
      expect(await runProbe(settings)).toBe(0)
      expect(await runProbe({ ...settings, TLS_CA: "" })).toBe(1)
      expect(await runProbe({ ...settings, ADMIN_CONSOLE_URL: "https://wrong.fixture.test" })).toBe(1)
      expect(
        await runProbe({
          ...settings,
          ADMIN_CONSOLE_URL: "https://public.fixture.test",
          TLS_HEALTH_SERVER_NAME: HOST,
        }),
      ).toBe(0)
      expect(await runProbe({ ...settings, TLS_CA: "", NODE_TLS_REJECT_UNAUTHORIZED: "0" })).toBe(1)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
