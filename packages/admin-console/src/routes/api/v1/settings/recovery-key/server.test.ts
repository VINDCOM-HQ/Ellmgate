import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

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
const LINK = { kid: "k1_BBBBBBBBBBBBBBBB", publicKey: "B".repeat(43), endorsedBy: SHEET.kid, sig: "S".repeat(86) }

const audits: Array<Record<string, unknown>> = []
const calls: string[] = []
let role: "admin" | "viewer" | "anonymous" = "admin"
const ownerLookups: Array<{ tenantId: string; userId: string }> = []
let hasSession = true
let csrfValid = true
let owner: { userUuid: string; email: string; authSource: string; isOwner: boolean } | null
let passwordValid = true
let exists = false
let rotationFailure: "invalid_proof" | "not_configured" | null = null
let authenticatedAtMs = Date.now()

function idToken(authTimeMs: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `${encode({ alg: "none" })}.${encode({ auth_time: Math.floor(authTimeMs / 1000) })}.sig`
}

class RecoveryKeyError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (role === "anonymous") throw new ApiError(401, "Unauthorized")
    if (role !== "admin") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT_ID, userId: "u", email: "owner@example.test", roles: ["admin"], session: null }
  },
  requireAuth: async () => {
    if (role === "anonymous") throw new ApiError(401, "Unauthorized")
    return {
      tenantId: TENANT_ID,
      userId: "local:owner@example.test",
      email: "owner@example.test",
      roles: ["admin"],
      session: hasSession
        ? { id: "s", csrfToken: "t", idpToken: idToken(authenticatedAtMs), createdAt: authenticatedAtMs }
        : null,
    }
  },
  validateCsrf: () => {
    if (!csrfValid) throw new ApiError(403, "CSRF validation failed")
  },
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    audits.push({ status, ...options })
  },
}))
mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: { verifyCurrentPassword: async () => passwordValid },
}))
mock.module("#lib/server/disaster-recovery/owner.ts", () => ({
  resolveOwner: async (caller: { tenantId: string; userId: string }) => {
    ownerLookups.push({ tenantId: caller.tenantId, userId: caller.userId })
    return owner
  },
}))
mock.module("#lib/server/disaster-recovery/recovery-key-store.ts", () => ({
  RecoveryKeyError,
  loadRecoveryKeyStatus: async () =>
    exists ? { configured: true, kid: SHEET.kid, publicKey: SHEET.publicKey, source: "setup" } : { configured: false },
  generateRecoveryKeyOnce: async () => {
    calls.push("generate")
    return exists ? { created: false } : { created: true, sheet: SHEET }
  },
  rotateRecoveryKey: async () => {
    calls.push("rotate")
    if (rotationFailure) throw new RecoveryKeyError(rotationFailure)
    return { kid: LINK.kid }
  },
}))

const route = await import("./+server")
const rotations = await import("./rotations/+server")

function post(body: unknown, path = ""): Request {
  return new Request(`https://console.example.test/api/v1/settings/recovery-key${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf-token": "t" },
    body: JSON.stringify(body),
  })
}

async function send(body: { action?: string } & Record<string, unknown>): Promise<Response> {
  const { action, ...rest } = body
  if (action === "rotate") return rotations.POST({ request: post(rest, "/rotations") } as never)
  return route.POST({ request: post(action === "generate" ? rest : body) } as never)
}

beforeEach(() => {
  ownerLookups.length = 0
  audits.length = 0
  calls.length = 0
  role = "admin"
  hasSession = true
  csrfValid = true
  owner = {
    userUuid: "22222222-2222-4222-8222-222222222222",
    email: "owner@example.test",
    authSource: "local",
    isOwner: true,
  }
  passwordValid = true
  exists = false
  rotationFailure = null
  authenticatedAtMs = Date.now()
})

describe("recovery key settings route", () => {
  test("admins read the public status without caching", async () => {
    exists = true
    const response = await route.GET({ request: new Request("https://console.example.test/x") } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const body = await response.json()
    expect(body.data).toMatchObject({ configured: true, kid: SHEET.kid })
    expect(JSON.stringify(body)).not.toContain(SHEET.privateKey)
  })

  test("non-admins cannot read the status", async () => {
    role = "viewer"
    const response = await route.GET({ request: new Request("https://console.example.test/x") } as never)
    expect(response.status).toBe(403)
  })

  test("requests without an interactive session are refused", async () => {
    hasSession = false
    const response = await send({ action: "generate", password: "correct horse battery" })
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  test("requests failing CSRF validation are refused", async () => {
    csrfValid = false
    const response = await send({ action: "generate", password: "correct horse battery" })
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  test("administrators who are not the owner are refused and audited", async () => {
    owner = { ...owner!, isOwner: false }
    const response = await send({ action: "generate", password: "correct horse battery" })
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
    expect(audits.map((entry) => entry.action)).toEqual(["deployment_recovery_key.refused"])
  })

  test("a local owner must re-enter the password", async () => {
    expect((await send({ action: "generate" })).status).toBe(400)
    passwordValid = false
    expect((await send({ action: "generate", password: "wrong password" })).status).toBe(403)
    expect(calls).toEqual([])
    expect(audits.every((entry) => entry.action === "deployment_recovery_key.refused")).toBe(true)
  })

  test("an SSO owner must have signed in within five minutes", async () => {
    owner = { ...owner!, authSource: "sso" }
    authenticatedAtMs = Date.now() - 10 * 60 * 1000
    const response = await send({ action: "generate" })
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("reauth_required")
    expect(calls).toEqual([])
  })

  test("generation returns the private key once, uncached, and audits only the key id", async () => {
    const response = await send({ action: "generate", password: "correct horse battery" })
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    const body = await response.json()
    expect(body.data.sheet).toEqual(SHEET)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      action: "deployment_recovery_key.generated",
      resource: "deployment_recovery_key",
      forceLog: true,
      details: { kid: SHEET.kid, change: { v: 1, fields: ["kid", "publicKey", "source"], masked: ["publicKey"] } },
    })
    expect(JSON.stringify(audits)).not.toContain(SHEET.privateKey)
  })

  test("generating when a recovery key exists is refused", async () => {
    exists = true
    const response = await send({ action: "generate", password: "correct horse battery" })
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe("recovery_key_exists")
  })

  test("rotation with a proof the current key did not sign is refused and audited", async () => {
    exists = true
    rotationFailure = "invalid_proof"
    const response = await send({ action: "rotate", password: "correct horse battery", rotation: LINK })
    expect(response.status).toBe(403)
    expect(audits.map((entry) => entry.action)).toEqual(["deployment_recovery_key.refused"])
  })

  test("rotation without a configured key is a conflict", async () => {
    rotationFailure = "not_configured"
    const response = await send({ action: "rotate", password: "correct horse battery", rotation: LINK })
    expect(response.status).toBe(409)
  })

  test("a valid rotation is audited and returns only public data", async () => {
    exists = true
    const response = await send({ action: "rotate", password: "correct horse battery", rotation: LINK })
    expect(response.status).toBe(200)
    expect(calls).toEqual(["rotate"])
    expect(audits[0]).toMatchObject({
      action: "deployment_recovery_key.rotated",
      details: {
        kid: LINK.kid,
        change: {
          v: 1,
          fields: ["kid", "publicKey", "source", "rotatedFromKid", "rotationSig"],
          masked: ["publicKey", "rotationSig"],
        },
      },
    })
    expect(JSON.stringify(await response.json())).not.toContain(SHEET.privateKey)
  })

  test("malformed bodies are rejected by validation", async () => {
    expect((await send({ action: "delete" })).status).toBe(400)
    expect((await send({ action: "rotate", password: "x", rotation: { kid: "nope" } })).status).toBe(400)
    expect((await send({ action: "generate", password: "x", extra: true })).status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe("recovery key settings route access", () => {
  test("answers 401 without a session on both methods", async () => {
    role = "anonymous"
    expect((await route.GET({ request: new Request("https://console.example.test/x") } as never)).status).toBe(401)
    expect((await send({ action: "generate", password: "pw" })).status).toBe(401)
    expect(calls).toEqual([])
  })

  test("checks ownership for the signed-in caller and refuses a body that names a foreign tenant", async () => {
    const foreign = await send({ action: "generate", password: "pw", tenantId: "f9000000-0000-4000-8000-000000000009" })
    expect(foreign.status).toBe(400)
    expect(calls).toEqual([])
    expect((await send({ action: "generate", password: "pw" })).status).toBe(200)
    expect(ownerLookups).toEqual([{ tenantId: TENANT_ID, userId: "local:owner@example.test" }])
  })
})
