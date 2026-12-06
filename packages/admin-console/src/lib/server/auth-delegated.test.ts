import { beforeEach, describe, expect, mock, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { EnterpriseEditionRequired } from "./enterprise/errors"

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const ISSUER = "https://console.example.test"
const SCAN_TIMEOUT_MS = 60_000
const denials: number[] = []
let delegatedCalls = 0
let communityCalls = 0

mock.module("#runtime-env", () => ({ env: () => ({ ADMIN_CONSOLE_URL: ISSUER }), isSecureCookies: () => true }))
mock.module("./audit", () => ({
  auditLogAccessDenial: async (input: { status: number }) => {
    denials.push(input.status)
  },
}))
mock.module("./auth-mode", () => ({
  resolveAuthMode: () => "local",
  ssoEnvConfigured: () => false,
  assertLocalAuthAllowed: () => {},
}))
mock.module("./local-issuer-tokens", () => ({
  LocalTokens: {
    verifyAccessToken: async () => {
      communityCalls += 1
      throw new Error("not a Community token")
    },
  },
}))
mock.module("./server-logger", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))
let botConsolePresent = true

mock.module("./enterprise/loaders/bot-host", () => ({
  loadBotHostConsole: async () => {
    if (!botConsolePresent) throw new EnterpriseEditionRequired()
    return { authenticateDelegated }
  },
}))

async function authenticateDelegated() {
  delegatedCalls += 1
  return {
    tenantId: TENANT_ID,
    userId: "idp-sub",
    email: "ada@example.com",
    roles: ["admins"],
    clientId: "ellmgate-bot-host",
    bearerAuthTime: 1,
    bearerIssuedAt: 1,
    delegation: {
      botHostId: "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e",
      replicaId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      epoch: 7,
      tier: "platform_strong",
      jti: "77777777-7777-4777-8777-777777777777",
      consoleUserId: "a1b2c3d4-0000-4000-8000-00000000a001",
      tools: [],
      mcpServers: [],
    },
  }
}

const { requireAuth, requireRole, DELEGATED_ROUTES } = await import("./auth")
const { handleError } = await import("./api-utils")

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
const token = (payload: Record<string, unknown>) => `${b64({ alg: "RS256", typ: "at+jwt" })}.${b64(payload)}.c2ln`
const DELEGATED = token({ azp: "ellmgate-bot-host", iss: ISSUER, act: { sub: "bot-host:x" } })

function bearer(path: string, value = DELEGATED): Request {
  return new Request(`${ISSUER}${path}`, { headers: { Authorization: `DPoP ${value}`, DPoP: "proof" } })
}

function plainBearer(path: string, value = DELEGATED): Request {
  return new Request(`${ISSUER}${path}`, { headers: { Authorization: `Bearer ${value}` } })
}

async function status(run: Promise<unknown>): Promise<number | "ok"> {
  return run.then(
    () => "ok" as const,
    (error: unknown) => (error as { status?: number }).status ?? -1,
  )
}

describe("delegated bearer tokens at the console", () => {
  beforeEach(() => {
    denials.length = 0
    delegatedCalls = 0
    communityCalls = 0
    botConsolePresent = true
  })

  test("without the Enterprise bot console a delegated token is refused as unauthenticated", async () => {
    botConsolePresent = false
    expect(await status(requireAuth(bearer("/api/v1/device/bot-host/turn-config"), { allowDelegated: true }))).toBe(401)
    expect(delegatedCalls).toBe(0)
  })

  test("the runtime allowlist is exactly the bot turn configuration route", () => {
    expect([...DELEGATED_ROUTES].sort()).toEqual(["/api/v1/device/bot-host/turn-config"])
  })

  test("opting in on a route outside the allowlist is refused at runtime", async () => {
    for (const path of [
      "/api/v1/device/bootstrap",
      "/api/v1/device/config",
      "/api/v1/device/heartbeats",
      "/api/v1/users",
    ]) {
      expect(await status(requireAuth(bearer(path), { allowDelegated: true }))).toBe(401)
    }
    expect(delegatedCalls).toBe(0)
  })

  test("the allowlist is matched on the pathname the router sees", async () => {
    const context = await requireAuth(bearer("/api/v1/device/bot-host/turn-%63onfig"), { allowDelegated: true })
    expect(context.delegation?.epoch).toBe(7)
    expect(await status(requireAuth(bearer("/api/v1/device/bot-host/turn-config%0A"), { allowDelegated: true }))).toBe(
      401,
    )
    expect(await status(requireAuth(bearer("/api/v1/device/%E0%A4%A"), { allowDelegated: true }))).toBe(401)
  })

  test("an allowlisted route that does not opt in refuses the delegated token", async () => {
    expect(await status(requireAuth(bearer("/api/v1/device/bot-host/turn-config")))).toBe(401)
    expect(delegatedCalls).toBe(0)
    expect(denials).toEqual([401])
  })

  test("requireRole refuses a delegated token even when its groups would grant the permission", async () => {
    expect(await status(requireRole(bearer("/api/v1/bot-hosts"), "admin"))).toBe(401)
    expect(delegatedCalls).toBe(0)
  })

  test("only the bot client from the console issuer takes the delegated branch; IdP tokens keep their path", async () => {
    const idp = token({ azp: "ellmgate-bot-host", iss: "https://login.example", act: { sub: "x" } })
    const actOnly = token({ azp: "ellmgate-tui", iss: ISSUER, act: { sub: "x" } })
    expect(
      await status(requireAuth(plainBearer("/api/v1/device/bot-host/turn-config", idp), { allowDelegated: true })),
    ).toBe(401)
    expect(
      await status(requireAuth(plainBearer("/api/v1/device/bot-host/turn-config", actOnly), { allowDelegated: true })),
    ).toBe(401)
    expect(delegatedCalls).toBe(0)
    expect(communityCalls).toBe(2)
  })

  test("a sender-constrained delegated token under Bearer is refused with a DPoP challenge", async () => {
    const refused = await requireAuth(plainBearer("/api/v1/device/bot-host/turn-config"), {
      allowDelegated: true,
    }).catch((error: unknown) => error)
    expect(refused).toMatchObject({ status: 401, code: "invalid_token" })
    expect(delegatedCalls).toBe(0)
    expect(communityCalls).toBe(0)
    const response = handleError(refused)
    expect(response.status).toBe(401)
    expect(response.headers.get("www-authenticate")).toBe('DPoP error="invalid_token", algs="EdDSA"')
    expect((await response.json()).error.code).toBe("invalid_token")
  })

  test("the DPoP scheme is accepted only for the delegated bot token", async () => {
    const idp = token({ azp: "ellmgate-tui", iss: ISSUER })
    const refused = await requireAuth(bearer("/api/v1/device/bot-host/turn-config", idp), {
      allowDelegated: true,
    }).catch((error: unknown) => error)
    expect(refused).toMatchObject({ status: 401, code: "invalid_token" })
    expect(delegatedCalls).toBe(0)
  })
})

const SRC = join(import.meta.dir, "..", "..")

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith(".ts") && !/\.test(-fixture)?\.ts$/.test(entry.name) ? [path] : []
  })
}

describe("delegated opt-in source scan", () => {
  test(
    "only the reviewed files pass allowDelegated, and every one of them is allowlisted at runtime",
    () => {
      const opted = sourceFiles(SRC)
        .filter((path) => /allowDelegated\s*:/.test(readFileSync(path, "utf8")))
        .map((path) => relative(SRC, path).split(sep).join("/"))
        .sort()
      expect(opted).toEqual([])
    },
    SCAN_TIMEOUT_MS,
  )
})
