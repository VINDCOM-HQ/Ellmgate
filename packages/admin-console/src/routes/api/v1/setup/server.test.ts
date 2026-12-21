import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { FirstRunSetupCode } from "#lib/server/first-run-setup-code.ts"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const SHEET = {
  type: "ellmgate.recovery-key",
  v: 1,
  deploymentId: TENANT_ID,
  kid: "k1_AAAAAAAAAAAAAAAA",
  publicKey: "A".repeat(43),
  privateKey: "P".repeat(64),
  createdAt: "2026-10-17T00:00:00.000Z",
  checksum: "0000-1111-2222-3333",
}

let setupOpen = true
let ownerExists = false
let recovery: "create" | "exists" | "fail" = "create"
const generated: Array<Record<string, unknown>> = []
const logged: unknown[] = []
const audits: Array<{ event: string; details: Record<string, unknown> }> = []
let setupAttemptsLeft = 1000
let createdOwnerFlag = true
const sessions: Array<{ groups: readonly string[] }> = []

mock.module("#lib/server/first-run-setup.ts", () => ({
  FIRST_RUN_SETUP_UNAVAILABLE: "Setup is not available.",
  firstRunSetupOpen: async () => setupOpen,
}))
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    exists: async () => ownerExists,
    createOwner: async (input: { email: string }) => {
      if (ownerExists) throw new ApiError(403, "An administrator account already exists.")
      return {
        tenantId: TENANT_ID,
        userId: `local:${input.email}`,
        userUuid: "22222222-2222-4222-8222-222222222222",
        email: input.email,
        displayName: "owner",
        isOwner: createdOwnerFlag,
        mustChangePassword: false,
      }
    },
  },
}))
mock.module("#lib/server/session-cookies.ts", () => ({
  establishBrowserSession: async (input: { groups: readonly string[] }) => {
    sessions.push({ groups: input.groups })
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    audits.push({ event, details })
  },
}))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumeSetupAttempt: async () => {
    setupAttemptsLeft -= 1
    return setupAttemptsLeft >= 0
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { error: (...args: unknown[]) => logged.push(args), warn: () => undefined, info: () => undefined },
}))
mock.module("#lib/server/disaster-recovery/recovery-key-store.ts", () => ({
  generateRecoveryKeyOnce: async (input: Record<string, unknown>) => {
    generated.push(input)
    if (recovery === "fail") throw new Error("database unavailable")
    return recovery === "exists" ? { created: false } : { created: true, sheet: SHEET }
  },
}))

const route = await import("./+server")

function post(body: unknown, clientAddress = "203.0.113.7"): Request {
  const request = new Request("https://console.example.test/api/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  bindRequestClientAddress(request, clientAddress)
  return request
}

let setupCode = ""
const OWNER = { email: "owner@example.test", password: "correct horse battery staple" }
let VALID: Record<string, string> = { ...OWNER }

async function issueSetupCode(): Promise<string> {
  const lines: string[] = []
  await FirstRunSetupCode.prepareAtBoot({
    setupOpen: async () => true,
    presetToken: () => undefined,
    log: (line) => lines.push(line),
  })
  const match = /First-run setup code: (\S+) /.exec(lines[0] ?? "")
  return match?.[1] ?? ""
}

beforeEach(async () => {
  setupCode = await issueSetupCode()
  VALID = { ...OWNER, setupCode }
  audits.length = 0
  setupAttemptsLeft = 1000
  setupOpen = true
  ownerExists = false
  recovery = "create"
  generated.length = 0
  logged.length = 0
  createdOwnerFlag = true
  sessions.length = 0
})

describe("first-run setup session groups", () => {
  test("the new owner's session carries the owner group from the owner flag", async () => {
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(200)
    expect(sessions).toEqual([{ groups: [ReservedGroups.LOCAL_ADMIN_GROUP] }])
  })

  test("the session carries no owner group when the created account is not flagged as owner", async () => {
    createdOwnerFlag = false
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(200)
    expect(sessions).toEqual([{ groups: [] }])
  })
})

describe("first-run setup recovery key", () => {
  test("setup returns the recovery key once, without caching", async () => {
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const body = await response.json()
    expect(body).toEqual({ data: { recovery: SHEET, recoveryPending: false } })
    expect(generated).toEqual([
      { tenantId: TENANT_ID, source: "setup", actorId: "22222222-2222-4222-8222-222222222222" },
    ])
  })

  test("a restored deployment keeps its recovery key and shows none", async () => {
    recovery = "exists"
    const body = await (await route.POST({ request: post(VALID), cookies: {} } as never)).json()
    expect(body).toEqual({ data: { recovery: null, recoveryPending: false } })
  })

  test("a recovery key failure does not leak details and tells the owner to generate it later", async () => {
    recovery = "fail"
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({ data: { recovery: null, recoveryPending: true } })
    expect(JSON.stringify(body)).not.toContain("database unavailable")
  })

  test("a concurrent setup that loses the race to create the owner is refused", async () => {
    ownerExists = true
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(403)
    expect(generated).toEqual([])
  })

  test("setup is refused with a generic message once the deployment is initialised", async () => {
    setupOpen = false
    const response = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { message: "Setup is not available." } })
    expect(generated).toEqual([])
  })

  test("reports setup state from the fresh eligibility check", async () => {
    setupOpen = true
    expect(await (await route.GET({} as never)).json()).toEqual({ data: { available: true, completed: false } })
    setupOpen = false
    expect(await (await route.GET({} as never)).json()).toEqual({ data: { available: false, completed: true } })
  })

  test("invalid input is rejected before anything is created", async () => {
    expect(FirstRunSetupCode.active()).toBe(true)
    const response = await route.POST({ request: post({ email: "x", password: "short" }), cookies: {} } as never)
    expect(response.status).toBe(400)
    expect(generated).toEqual([])
  })

  test("an owner password longer than 128 characters is refused before anything is created", async () => {
    const response = await route.POST({
      request: post({ ...VALID, password: "correct horse battery ".repeat(6) }),
      cookies: {},
    } as never)
    expect(response.status).toBe(400)
    expect(JSON.stringify(await response.json())).toContain("Password must be at most 128 characters.")
    expect(ownerExists).toBe(false)
    expect(generated).toEqual([])
  })
})

describe("first-run setup code", () => {
  test("a request without the setup code is refused with 401 and audited", async () => {
    const response = await route.POST({ request: post(OWNER), cookies: {} } as never)
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { message: "Invalid setup code." } })
    expect(generated).toEqual([])
    expect(audits).toEqual([
      {
        event: "auth_failure",
        details: { reason: "setup_code_invalid", ip: "203.0.113.7", path: "/api/v1/setup" },
      },
    ])
  })

  test("a wrong setup code is refused with 401, audited, and nothing is created", async () => {
    const response = await route.POST({
      request: post({ ...OWNER, setupCode: "AAAA-BBBB-CCCC" }),
      cookies: {},
    } as never)
    expect(response.status).toBe(401)
    expect(generated).toEqual([])
    expect(audits.map((entry) => entry.details.reason)).toEqual(["setup_code_invalid"])
  })

  test("loopback callers get no exemption", async () => {
    const response = await route.POST({ request: post(OWNER, "127.0.0.1"), cookies: {} } as never)
    expect(response.status).toBe(401)
    expect(audits[0]?.details.ip).toBe("127.0.0.1")
  })

  test("repeated guesses hit the per-address rate limit and are audited", async () => {
    setupAttemptsLeft = 3
    const statuses: number[] = []
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await route.POST({ request: post({ ...OWNER, setupCode: "WRONG" }), cookies: {} } as never)
      statuses.push(response.status)
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429])
    expect(audits.map((entry) => entry.details.reason)).toEqual([
      "setup_code_invalid",
      "setup_code_invalid",
      "setup_code_invalid",
      "setup_rate_limited",
      "setup_rate_limited",
    ])
  })

  test("the correct code creates the owner once, then stops working", async () => {
    const first = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(first.status).toBe(200)
    expect(FirstRunSetupCode.active()).toBe(false)
    expect(audits.at(-1)).toMatchObject({ event: "login", details: { reason: "first_run_setup" } })
    const second = await route.POST({ request: post(VALID), cookies: {} } as never)
    expect(second.status).toBe(401)
    expect(generated).toHaveLength(1)
  })

  test("the code stays valid when owner creation fails, so the operator can retry", async () => {
    const weak = await route.POST({ request: post({ ...VALID, password: "short" }), cookies: {} } as never)
    expect(weak.status).toBe(400)
    expect(FirstRunSetupCode.active()).toBe(true)
  })
})
