import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { createServer, type ServerOptions } from "node:tls"
import { fileURLToPath } from "node:url"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { createCertificateAuthority, issueLeafCertificate, validFor } from "@vindcom/platform-core/testing/test-pki"
import Redis from "ioredis"
import { redisTlsOptions } from "./redis-tls"

const scratch = createScratchDirSync("console-redis-tls")
const caFile = join(scratch.path, "redis-ca.pem")
const otherCaFile = join(scratch.path, "other-ca.pem")
let fixtures: { trusted: ServerOptions; wrongName: ServerOptions; otherIssuer: ServerOptions }

beforeAll(async () => {
  const redisCa = await createCertificateAuthority("redis fixture CA")
  const otherCa = await createCertificateAuthority("other fixture CA")
  writeFileSync(caFile, redisCa.certPem)
  writeFileSync(otherCaFile, otherCa.certPem)

  async function serverOptions(issuer: typeof redisCa, host: string): Promise<ServerOptions> {
    const leaf = await issueLeafCertificate({
      issuer,
      name: host,
      subjectAltNames: [{ type: "ip", value: host }],
      validity: validFor(86_400_000),
      extendedKeyUsages: ["serverAuth"],
    })
    return { cert: leaf.certPem, key: leaf.keyPem }
  }
  const [trusted, wrongName, otherIssuer] = await Promise.all([
    serverOptions(redisCa, "127.0.0.1"),
    serverOptions(redisCa, "127.0.0.2"),
    serverOptions(otherCa, "127.0.0.1"),
  ])
  fixtures = { trusted, wrongName, otherIssuer }
  writeFileSync(join(scratch.path, "console-cert.pem"), String(trusted.cert))
  writeFileSync(join(scratch.path, "console-key.pem"), String(trusted.key), { mode: 0o600 })
})

afterAll(() => removeScratchDirSync(scratch))

async function pingRedis(options: ServerOptions, rootFile: string): Promise<string> {
  const server = createServer(options, (socket) => {
    socket.on("error", () => {})
    socket.on("data", () => socket.write("+PONG\r\n"))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const url = `rediss://127.0.0.1:${(server.address() as AddressInfo).port}`
  const client = new Redis(url, {
    ...redisTlsOptions(url, rootFile),
    lazyConnect: true,
    enableReadyCheck: false,
    retryStrategy: () => null,
    connectTimeout: 1_000,
  })
  client.on("error", () => {})
  try {
    await client.connect()
    return await client.ping()
  } finally {
    client.disconnect()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("Console Redis TLS", () => {
  it("preserves ordinary development and system-trusted TLS URLs without a scoped CA", () => {
    expect(redisTlsOptions("redis://127.0.0.1:6379", "", { ELLMGATE_ENV: "development" })).toEqual({})
    expect(redisTlsOptions("rediss://redis.example.test", "")).toMatchObject({
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    })
  })

  it.each(["redis://redis:6379", "rediss://redis:6379?family=4", "rediss://redis:6379#ignored", "not a URL"])(
    "refuses the configured CA with %s",
    (url) => expect(() => redisTlsOptions(url, caFile)).toThrow("requires a rediss:// URL"),
  )

  it("rejects URL-supplied TLS options without a private CA and preserves other query options", () => {
    expect(() => redisTlsOptions("rediss://redis:6380?tls=", "")).toThrow("must not be supplied in REDIS_URL")
    expect(() => redisTlsOptions("rediss://redis:6380?tls=", caFile)).toThrow("must not be supplied in REDIS_URL")
    expect(redisTlsOptions("rediss://redis:6380/2?family=4", "")).toMatchObject({
      tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    })
  })

  it("refuses plaintext Redis at the production entry point when TLS is required", async () => {
    const server = fileURLToPath(new URL("../server.js", import.meta.url))
    const child = Bun.spawn([process.execPath, "--no-env-file", server], {
      env: {
        ADMIN_CONSOLE_DOTENV_DISABLED: "1",
        ADMIN_CONSOLE_URL: "https://127.0.0.1",
        TLS_CERT: join(scratch.path, "console-cert.pem"),
        TLS_KEY: join(scratch.path, "console-key.pem"),
        REDIS_URL: "redis://127.0.0.1:6379",
        REQUIRE_REDIS_TLS: "true",
      },
      stdout: "ignore",
      stderr: "pipe",
    })
    expect(await child.exited).toBe(1)
    expect(await child.stderr.text()).toContain(
      "Redis transport requires a rediss:// URL outside explicit development mode.",
    )
  })

  it("refuses missing and unreadable CA files", () => {
    for (const unusablePath of [join(scratch.path, "missing.pem"), " "]) {
      expect(() => redisTlsOptions("rediss://redis:6380", unusablePath)).toThrow("readable PEM certificate bundle")
    }
  })

  it("uses the intended CA and hostname for Redis commands", async () => {
    expect(await pingRedis(fixtures.trusted, caFile)).toBe("PONG")
  })

  it("refuses the right CA with the wrong hostname", async () => {
    await expect(pingRedis(fixtures.wrongName, caFile)).rejects.toThrow()
  })

  it("refuses the right hostname with a different CA", async () => {
    expect(await pingRedis(fixtures.otherIssuer, otherCaFile)).toBe("PONG")
    await expect(pingRedis(fixtures.otherIssuer, caFile)).rejects.toThrow()
  })
})
