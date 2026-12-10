import { describe, it, expect, mock, beforeEach } from "bun:test"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const HOME_DB_USER_ID = "d1000000-0000-4000-8000-000000000001"
const FOREIGN_DB_USER_ID = "d9000000-0000-4000-8000-000000000009"
const HOME_SUBJECT = "oidc-subject-home"
const FOREIGN_ONLY_SUBJECT = "oidc-subject-foreign"

const access = createAccessSimulator()
const authState: { clientId?: string } = {}

const REVOKED_AGENT_ID = "a1000000-0000-4000-8000-0000000000aa"
const ACTIVE_AGENT_ID = "a1000000-0000-4000-8000-0000000000ab"

const fakeTables: Record<string, Record<string, unknown>[]> = {
  agent_registration: [
    {
      id: REVOKED_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "revoked-laptop",
      machineUpn: null,
      revokedAt: new Date("2026-10-01T00:00:00Z"),
      deviceId: null,
      deviceSecretHash: null,
      agentType: "tui",
    },
    {
      id: ACTIVE_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "known-laptop",
      machineUpn: null,
      revokedAt: null,
      deviceId: null,
      deviceSecretHash: null,
      agentType: "desktop",
    },
  ],
  user: [
    {
      id: HOME_DB_USER_ID,
      tenantId: HOME_TENANT_ID,
      entraObjectId: HOME_SUBJECT,
      idpUserId: HOME_SUBJECT,
      email: "member@corp.example",
      displayName: "Member",
    },
    {
      id: FOREIGN_DB_USER_ID,
      tenantId: FOREIGN_TENANT_ID,
      entraObjectId: FOREIGN_ONLY_SUBJECT,
      idpUserId: FOREIGN_ONLY_SUBJECT,
      email: "foreign@other.example",
      displayName: "Foreign",
    },
  ],
}
const fake = {
  ...createFakeDb(fakeTables),
  tables: fakeTables as Record<"agent_registration" | "user", Record<string, unknown>[]>,
}

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: async (request: Request) => ({ ...(await access.requireAuth(request)), clientId: authState.clientId }),
}))

const auditCalls: Array<{ status: number; options: Record<string, unknown> | undefined }> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    auditCalls.push({ status, options })
  },
}))
mock.module("#lib/server/config-version.ts", () => ({ computeConfigVersion: async () => "cfg-1" }))
mock.module("#lib/server/signing-secret.ts", () => ({
  loadAuditSigningKey: async () => null,
}))
mock.module("#lib/server/subject-role-resolution.ts", () => ({ matchRolesForTenantSubject: async () => [] }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({
    tier: "enterprise",
    licensed: true,
    features: {},
    expiresAt: null,
    status: "active",
    enforced: false,
  }),
}))

import * as __actualDepartmentUtils from "#lib/server/department-utils.ts"
mock.module("#lib/server/department-utils.ts", () => ({
  ...__actualDepartmentUtils,
  resolvePrimaryDepartmentAt: async () => null,
}))

mock.module("#db", () => ({ db: fake.db }))

type Blocking = { name: string; kind: "tokens" | "cost"; blockedUntil: string | null; message: string }
const evaluatorState: { blocking: Blocking | null; subjects: Array<{ userId: string; tenantId: string }> } = {
  blocking: null,
  subjects: [],
}

import * as __actualEvaluator from "#lib/server/token-limit-evaluator.ts"
mock.module("#lib/server/token-limit-evaluator.ts", () => ({
  ...__actualEvaluator,
  evaluateTokenLimits: async (subject: { userId: string; tenantId: string }) => {
    evaluatorState.subjects.push(subject)
    return {
      usageLimits: [],
      blocked: evaluatorState.blocking !== null,
      blocking: evaluatorState.blocking,
      remainingTokens: null,
    }
  },
}))

type GateUserKey = { key: { id: string; tenantId: string; activationId: string }; attested: boolean }
type GateResult =
  | {
      kind: "continue"
      activation: { id: string; tenantId: string } | null
      userKey: GateUserKey | null
      responseHeaders: Record<string, string>
    }
  | { kind: "respond"; response: Response }
const CONTINUE: GateResult = { kind: "continue", activation: null, userKey: null, responseHeaders: {} }
const gateState: { result: GateResult; calls: Array<{ purpose: string; tenantId: string }> } = {
  result: CONTINUE,
  calls: [],
}
const bindCalls: Array<{ agentId: string; activationId: string; userKeyId?: string | null }> = []
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string, caller: { tenantId: string }) => {
    gateState.calls.push({ purpose, tenantId: caller.tenantId })
    return gateState.result
  },
}))
mock.module("#lib/server/enrollment/activation-store.ts", () => ({
  bindRegistrationToActivation: async (input: { agentId: string; activationId: string; userKeyId: string | null }) => {
    bindCalls.push(
      input.userKeyId
        ? { agentId: input.agentId, activationId: input.activationId, userKeyId: input.userKeyId }
        : { agentId: input.agentId, activationId: input.activationId },
    )
  },
}))

const { POST } = await import("./+server")
const { generateDeviceCredential, hashDeviceSecret } = await import("#lib/server/device-credential.ts")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")
const DEVICE_AGENT_ID = "a1000000-0000-4000-8000-0000000000ac"

const heartbeat = (body: Record<string, unknown>) =>
  POST(
    routeEvent("http://localhost/api/v1/device/heartbeats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hostname: "laptop-1", agentVersion: "1.0.0", sessionCount: 0, uptimeSeconds: 0, ...body }),
    }),
  )

const registeredAgentType = (): unknown => {
  const insert = fake.writes.find((write) => write.op === "insert")
  return (insert?.values as { agentType?: unknown } | undefined)?.agentType
}

async function heartbeatData(response: Response): Promise<DeviceHeartbeat.Response> {
  return DeviceHeartbeat.ResponseBody.parse(await response.json()).data
}

describe("POST /api/v1/device/heartbeats agent type", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await heartbeat({ agentType: "tui" })).status).toBe(401)
  })

  it("rejects an integration agent type with 400 and registers nothing", async () => {
    const res = await heartbeat({ agentType: "integration" })
    expect(res.status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("rejects integration even when a community client id is present", async () => {
    authState.clientId = "ellmgate-desktop"
    expect((await heartbeat({ agentType: "integration" })).status).toBe(400)
  })

  it("rejects an unrecognised agent type with 400", async () => {
    expect((await heartbeat({ agentType: "gateway-service" })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })

  it("derives the type from a community client id and ignores the claim", async () => {
    authState.clientId = "ellmgate-vscode"
    expect((await heartbeat({ agentType: "desktop" })).status).toBe(200)
    expect(registeredAgentType()).toBe("vscode")
  })

  it("accepts a recognised interactive type for an enterprise IdP token", async () => {
    authState.clientId = "enterprise-agent-app"
    expect((await heartbeat({ agentType: "desktop" })).status).toBe(200)
    expect(registeredAgentType()).toBe("desktop")
  })

  it("registers the heartbeat against the caller's tenant only", async () => {
    await heartbeat({ agentType: "tui" })
    const insert = fake.writes.find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({ tenantId: HOME_TENANT_ID, userId: HOME_DB_USER_ID })
  })

  it("does not match a user that exists only in a foreign tenant", async () => {
    access.signIn(principal({ userId: FOREIGN_ONLY_SUBJECT }))
    expect((await heartbeat({ agentType: "tui" })).status).toBe(404)
    expect(fake.writes).toEqual([])
  })

  it("returns 400 for an invalid body", async () => {
    expect((await heartbeat({ agentVersion: "", agentType: "tui" })).status).toBe(400)
  })

  it("refuses unknown and retired fields and retired client types with 400", async () => {
    for (const extra of [{ hostnameEncrypted: false }, { uptime: 5 }, { agentType: "cli" }, { agentType: "web" }]) {
      expect((await heartbeat({ agentType: "tui", ...extra })).status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })
})

describe("POST /api/v1/device/heartbeats revoked registrations", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("returns blocked with the revoke reason and never re-registers the device", async () => {
    const res = await heartbeat({ hostname: "revoked-laptop", agentType: "tui" })
    expect(res.status).toBe(200)
    const body = await heartbeatData(res)
    expect(body.blocked).toBe(true)
    expect(body.blockedReason).toBe("registration_revoked")
    expect(body.blockedUntil).toBeNull()
    expect(fake.writes.some((write) => write.op === "insert")).toBe(false)
    const updates = fake.writes.filter((write) => write.op === "update" && write.table === "agent_registration")
    expect(updates.length).toBe(1)
    expect(Object.keys(updates[0]?.values as Record<string, unknown>)).toEqual(["lastHeartbeatAt"])
  })

  it("keeps refreshing an active registration without blocking it", async () => {
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    const body = await heartbeatData(res)
    expect(body.blocked).toBe(false)
    expect(fake.writes.some((write) => write.op === "insert")).toBe(false)
    const update = fake.writes.find((write) => write.op === "update" && write.table === "agent_registration")
    expect(update?.values).toMatchObject({ agentType: "desktop", hostname: "known-laptop" })
  })
})

describe("POST /api/v1/device/heartbeats limit state", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    evaluatorState.subjects.length = 0
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("evaluates limits for the resolved database user through the shared evaluator", async () => {
    await heartbeat({ agentType: "tui" })
    expect(evaluatorState.subjects).toEqual([
      expect.objectContaining({ tenantId: HOME_TENANT_ID, userId: HOME_DB_USER_ID }),
    ])
  })

  it("returns the shared evaluator's blocking limit as the heartbeat block", async () => {
    evaluatorState.blocking = {
      name: "Team cap",
      kind: "tokens",
      blockedUntil: "2026-10-07T00:00:00.000Z",
      message: 'Token limit "Team cap" reached: 10 of 10 tokens used.',
    }
    const body = await heartbeatData(await heartbeat({ agentType: "tui" }))
    expect(body).toMatchObject({
      blocked: true,
      blockedReason: "quota_exceeded",
      blockedUntil: "2026-10-07T00:00:00.000Z",
    })
  })

  it("lets a revocation override a limit block", async () => {
    evaluatorState.blocking = { name: "Cap", kind: "cost", blockedUntil: "2026-10-07T00:00:00.000Z", message: "Spend" }
    const body = await heartbeatData(await heartbeat({ hostname: "revoked-laptop", agentType: "tui" }))
    expect(body.blockedReason).toBe("registration_revoked")
    expect(body.blockedUntil).toBeNull()
  })
})

describe("POST /api/v1/device/heartbeats device credential", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  const withCredential = (body: Record<string, unknown>, credential: { id: string; secret: string }) =>
    POST(
      routeEvent("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hostname: "laptop-1",
          agentVersion: "1.0.0",
          sessionCount: 0,
          uptimeSeconds: 0,
          device: credential,
          ...body,
        }),
      }),
    )

  it("issues a device credential on the first heartbeat, stores only its hash, and marks the response no-store", async () => {
    const res = await heartbeat({ hostname: "brand-new-host", agentType: "tui" })
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = await heartbeatData(res)
    expect(body.device?.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(body.device?.secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const insert = fake.writes.find((write) => write.op === "insert")?.values as Record<string, unknown>
    expect(insert.deviceId).toBe(body.device?.id)
    expect(insert.deviceSecretHash).toBe(hashDeviceSecret(body.device?.secret ?? ""))
    expect(JSON.stringify(insert)).not.toContain(body.device?.secret ?? "missing-secret")
  })

  it("keys the registration by device id so a hostname change only updates the field", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: DEVICE_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "old-name",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const res = await withCredential({ hostname: "new-name", agentType: "tui" }, credential)
    const body = await heartbeatData(res)
    expect(body.device).toBeUndefined()
    expect(body.blocked).toBe(false)
    expect(fake.writes.some((write) => write.op === "insert")).toBe(false)
    const update = fake.writes.find((write) => write.op === "update" && write.table === "agent_registration")
    expect(update?.values).toMatchObject({ hostname: "new-name" })
  })

  it("refuses a known device presented with the wrong secret", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: "a1000000-0000-4000-8000-0000000000ad",
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "secret-host",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(generateDeviceCredential().secret),
      agentType: "tui",
    })
    const res = await withCredential({ hostname: "secret-host", agentType: "tui" }, credential)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("device_credential_invalid")
    expect(fake.writes.length).toBe(0)
  })

  it("refuses a revoked device even when it reports a new hostname", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: "a1000000-0000-4000-8000-0000000000ae",
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "was-revoked",
      machineUpn: null,
      revokedAt: new Date("2026-10-01T00:00:00Z"),
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const body = await heartbeatData(await withCredential({ hostname: "fresh-name", agentType: "tui" }, credential))
    expect(body.blocked).toBe(true)
    expect(body.blockedReason).toBe("registration_revoked")
    expect(fake.writes.some((write) => write.op === "insert")).toBe(false)
  })

  it("rejects a partial or malformed device credential in the body with 400", async () => {
    const { id, secret } = generateDeviceCredential()
    for (const device of [
      { id },
      { secret },
      { id: "../etc", secret },
      { id, secret: "short" },
      { id, secret, extra: 1 },
    ]) {
      const res = await heartbeat({ agentType: "tui", device })
      expect(res.status).toBe(400)
    }
    expect(fake.writes).toEqual([])
  })

  it("never reads a device credential from request headers", async () => {
    const credential = generateDeviceCredential()
    const res = await POST(
      routeEvent("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ellmgate-device-id": credential.id,
          "x-ellmgate-device-secret": credential.secret,
        },
        body: JSON.stringify({
          hostname: "header-host",
          agentVersion: "1.0.0",
          agentType: "tui",
          sessionCount: 0,
          uptimeSeconds: 0,
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect((await heartbeatData(res)).device?.id).not.toBe(credential.id)
  })

  it("refuses a usage delta with 400, since heartbeats carry no usage", async () => {
    const usage = {
      inputTokens: 1,
      outputTokens: 1,
      reasoningTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroCents: 0,
      requestCount: 1,
    }
    expect((await heartbeat({ agentType: "webui", usage })).status).toBe(400)
    expect(fake.writes).toEqual([])
  })
})

describe("POST /api/v1/device/heartbeats UPN mismatch and suspension", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("still detects a UPN mismatch when an enterprise token claims to be a browser agent", async () => {
    await heartbeat({ hostname: "someone-elses-pc", agentType: "webui" })
    const insert = fake.writes.find((write) => write.op === "insert")?.values as Record<string, unknown>
    expect(insert.upnMismatch).toBe(true)
  })

  it("skips UPN mismatch only for the trusted WebUI client id", async () => {
    authState.clientId = "ellmgate-webui"
    await heartbeat({ hostname: "someone-elses-pc-2", agentType: "tui" })
    const insert = fake.writes.find((write) => write.op === "insert")?.values as Record<string, unknown>
    expect(insert.upnMismatch).toBe(false)
  })

  it("blocks a suspended user with the suspension message", async () => {
    const user = fake.tables.user.find((row) => row.id === HOME_DB_USER_ID)!
    user.suspendedAt = new Date("2026-10-05T00:00:00Z")
    try {
      const body = await heartbeatData(await heartbeat({ agentType: "tui" }))
      expect(body.blocked).toBe(true)
      expect(body.blockedReason).toBe("account_suspended")
    } finally {
      user.suspendedAt = null
    }
  })
})

describe("POST /api/v1/device/heartbeats audit", () => {
  beforeEach(() => {
    fake.writes.length = 0
    auditCalls.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("does not audit a routine heartbeat from a known registration", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: "a1000000-0000-4000-8000-0000000000af",
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      hostname: "routine-host",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const res = await POST(
      routeEvent("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hostname: "routine-host",
          agentVersion: "1.0.0",
          agentType: "tui",
          sessionCount: 0,
          uptimeSeconds: 0,
          device: credential,
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(auditCalls).toEqual([])
  })

  it("audits registration creation once with the issued device id and no secret", async () => {
    const res = await heartbeat({ hostname: "audit-new-host", agentType: "tui" })
    const body = await heartbeatData(res)
    expect(auditCalls).toHaveLength(1)
    expect(auditCalls[0]?.options).toMatchObject({
      action: "device_credential_issued",
      resource: "agent_registration",
      details: { agentType: "tui", deviceId: body.device?.id },
    })
    expect(JSON.stringify(auditCalls)).not.toContain(body.device?.secret ?? "missing-secret")
  })

  it("audits a refused heartbeat from a revoked registration as a 403", async () => {
    await heartbeat({ hostname: "revoked-laptop", agentType: "tui" })
    expect(auditCalls).toHaveLength(1)
    expect(auditCalls[0]).toMatchObject({
      status: 403,
      options: { action: "heartbeat_refused", resource: "agent_registration", resourceId: REVOKED_AGENT_ID },
    })
  })
})

describe("POST /api/v1/device/heartbeats device enrolment binding", () => {
  const ACTIVATION_ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    bindCalls.length = 0
    gateState.calls.length = 0
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("checks the device proof against the caller's tenant with the heartbeat purpose", async () => {
    await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    expect(gateState.calls).toEqual([{ purpose: "heartbeat", tenantId: HOME_TENANT_ID }])
    expect(bindCalls).toEqual([])
  })

  it("binds the registration to the activation only after a verified signed heartbeat", async () => {
    gateState.result = { ...CONTINUE, activation: { id: ACTIVATION_ID, tenantId: HOME_TENANT_ID } }
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    expect(res.status).toBe(200)
    expect(bindCalls).toEqual([{ agentId: ACTIVE_AGENT_ID, activationId: ACTIVATION_ID }])
  })

  it("never binds a revoked registration", async () => {
    gateState.result = { ...CONTINUE, activation: { id: ACTIVATION_ID, tenantId: HOME_TENANT_ID } }
    await heartbeat({ hostname: "revoked-laptop", agentType: "tui" })
    expect(bindCalls).toEqual([])
  })

  it("binds the registration to the user key's machine enrolment and returns the device certificate", async () => {
    const USER_KEY_ID = "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
    gateState.result = {
      ...CONTINUE,
      userKey: { key: { id: USER_KEY_ID, tenantId: HOME_TENANT_ID, activationId: ACTIVATION_ID }, attested: true },
      responseHeaders: { "x-ellmgate-device-cert": "body.envelope.signature" },
    }
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    expect(res.status).toBe(200)
    expect(res.headers.get("x-ellmgate-device-cert")).toBe("body.envelope.signature")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(bindCalls).toEqual([{ agentId: ACTIVE_AGENT_ID, activationId: ACTIVATION_ID, userKeyId: USER_KEY_ID }])
  })

  it("returns the gate's response and registers nothing when the proof is refused or revoked", async () => {
    gateState.result = { kind: "respond", response: new Response("{}", { status: 403 }) }
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    expect(res.status).toBe(403)
    expect(fake.writes).toEqual([])
    expect(bindCalls).toEqual([])
  })
})

describe("POST /api/v1/device/heartbeats engine version", () => {
  const ENGINE_VERSION = "0.1.0"
  const FOREIGN_DEVICE_AGENT_ID = "a1000000-0000-4000-8000-0000000000af"
  const OTHER_USER_DEVICE_AGENT_ID = "a1000000-0000-4000-8000-0000000000b0"

  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  const registrationWrites = () => fake.writes.filter((write) => write.table === "agent_registration")

  const withDevice = (body: Record<string, unknown>, credential: { id: string; secret: string }) =>
    POST(
      routeEvent("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hostname: "laptop-1",
          agentVersion: "1.0.0",
          sessionCount: 0,
          uptimeSeconds: 0,
          device: credential,
          ...body,
        }),
      }),
    )

  it("returns 401 without authentication and stores no engine version", async () => {
    access.signOut()
    expect((await heartbeat({ agentType: "tui", engineVersion: ENGINE_VERSION })).status).toBe(401)
    expect(registrationWrites()).toEqual([])
  })

  it("returns the gate's 403 and stores no engine version when the device proof is refused", async () => {
    gateState.result = { kind: "respond", response: new Response("{}", { status: 403 }) }
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop", engineVersion: ENGINE_VERSION })
    expect(res.status).toBe(403)
    expect(registrationWrites()).toEqual([])
  })

  it("is CSRF-checked when a browser session cookie is presented", () => {
    expect(requiresCsrfCheck("/api/v1/device/heartbeats", "POST")).toBe(true)
  })

  it("records the engine version on a new registration", async () => {
    const res = await heartbeat({ hostname: "engine-host", agentType: "tui", engineVersion: ENGINE_VERSION })
    expect(res.status).toBe(200)
    const insert = registrationWrites().find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      agentVersion: "1.0.0",
      engineVersion: ENGINE_VERSION,
    })
  })

  it("refreshes the engine version on a known registration and clears it when not reported", async () => {
    await heartbeat({ hostname: "known-laptop", agentType: "desktop", engineVersion: ENGINE_VERSION })
    const reported = registrationWrites().find((write) => write.op === "update")
    expect(reported?.values).toMatchObject({ engineVersion: ENGINE_VERSION })
    fake.writes.length = 0
    await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    const omitted = registrationWrites().find((write) => write.op === "update")
    expect(omitted?.values).toMatchObject({ engineVersion: null })
  })

  it("never writes the engine version onto another user's device registration", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: OTHER_USER_DEVICE_AGENT_ID,
      tenantId: HOME_TENANT_ID,
      userId: "d1000000-0000-4000-8000-000000000099",
      hostname: "colleague-host",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const res = await withDevice({ hostname: "my-host", agentType: "tui", engineVersion: ENGINE_VERSION }, credential)
    expect(res.status).toBe(200)
    expect(registrationWrites().some((write) => write.op === "update")).toBe(false)
    const insert = registrationWrites().find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({ userId: HOME_DB_USER_ID, engineVersion: ENGINE_VERSION })
  })

  it("never writes the engine version onto a foreign tenant's device registration", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: FOREIGN_DEVICE_AGENT_ID,
      tenantId: FOREIGN_TENANT_ID,
      userId: FOREIGN_DB_USER_ID,
      hostname: "foreign-host",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const res = await withDevice(
      { hostname: "foreign-host", agentType: "tui", engineVersion: ENGINE_VERSION },
      credential,
    )
    expect(res.status).toBe(200)
    expect(registrationWrites().some((write) => write.op === "update")).toBe(false)
    const insert = registrationWrites().find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({ tenantId: HOME_TENANT_ID, userId: HOME_DB_USER_ID })
  })

  for (const [label, engineVersion] of [
    ["an empty", ""],
    ["an over-long", "9".repeat(65)],
    ["a CRLF-carrying", "0.1.0\r\nX-Injected: 1"],
    ["a markup-carrying", "<script>"],
    ["a non-string", 1],
  ] as const) {
    it(`rejects ${label} engine version with 400 and registers nothing`, async () => {
      const res = await heartbeat({ hostname: "engine-host", agentType: "tui", engineVersion })
      expect(res.status).toBe(400)
      expect(registrationWrites()).toEqual([])
    })
  }
})

describe("POST /api/v1/device/heartbeats config status", () => {
  beforeEach(() => {
    fake.writes.length = 0
    auditCalls.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  const configAudits = () => auditCalls.filter((call) => call.options?.action === "agent_config_format_unsupported")

  it("audits a device that cannot read the console config format", async () => {
    const res = await heartbeat({
      hostname: "known-laptop",
      agentType: "desktop",
      engineVersion: "0.1.0",
      configStatus: "config_format_unsupported",
    })
    expect(res.status).toBe(200)
    expect(configAudits()).toHaveLength(1)
    expect(configAudits()[0]).toMatchObject({
      status: 200,
      options: {
        resource: "agent_registration",
        details: { configStatus: "config_format_unsupported", agentType: "desktop", engineVersion: "0.1.0" },
      },
    })
  })

  it("does not audit a heartbeat without a config status", async () => {
    await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    expect(configAudits()).toEqual([])
  })

  it("returns 401 and 403 before reading the config status", async () => {
    access.signOut()
    expect((await heartbeat({ agentType: "tui", configStatus: "config_format_unsupported" })).status).toBe(401)
    access.signIn(principal({ userId: HOME_SUBJECT }))
    gateState.result = { kind: "respond", response: new Response("{}", { status: 403 }) }
    expect((await heartbeat({ agentType: "tui", configStatus: "config_format_unsupported" })).status).toBe(403)
    expect(configAudits()).toEqual([])
  })

  for (const configStatus of ["config_pending", "", "CONFIG_FORMAT_UNSUPPORTED", 1, "x\r\ny"]) {
    it(`rejects config status ${JSON.stringify(configStatus)} with 400 and registers nothing`, async () => {
      const res = await heartbeat({ hostname: "engine-host", agentType: "tui", configStatus })
      expect(res.status).toBe(400)
      expect(fake.writes.filter((write) => write.table === "agent_registration")).toEqual([])
      expect(configAudits()).toEqual([])
    })
  }
})

describe("POST /api/v1/device/heartbeats client update report", () => {
  const FOREIGN_REPORT_AGENT_ID = "a1000000-0000-4000-8000-0000000000c1"

  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  const registrationWrites = () => fake.writes.filter((write) => write.table === "agent_registration")

  it("stores the config status and contract on a new registration", async () => {
    const res = await heartbeat({
      hostname: "report-host",
      agentType: "desktop",
      engineVersion: "1.1.0",
      configStatus: "engine_update_required",
      configContract: 1,
    })
    expect(res.status).toBe(200)
    const insert = registrationWrites().find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({
      tenantId: HOME_TENANT_ID,
      userId: HOME_DB_USER_ID,
      agentType: "desktop",
      agentVersion: "1.0.0",
      engineVersion: "1.1.0",
      configStatus: "engine_update_required",
      configContract: 1,
    })
  })

  it("refreshes the latest report on a known registration and clears it when an older client stops sending it", async () => {
    await heartbeat({ hostname: "known-laptop", agentType: "desktop", configContract: 1 })
    const reported = registrationWrites().find((write) => write.op === "update")
    expect(reported?.values).toMatchObject({ configStatus: null, configContract: 1 })
    fake.writes.length = 0
    await heartbeat({ hostname: "known-laptop", agentType: "desktop", configStatus: "config_format_unsupported" })
    const refused = registrationWrites().find((write) => write.op === "update")
    expect(refused?.values).toMatchObject({ configStatus: "config_format_unsupported", configContract: null })
    fake.writes.length = 0
    await heartbeat({ hostname: "known-laptop", agentType: "desktop" })
    const omitted = registrationWrites().find((write) => write.op === "update")
    expect(omitted?.values).toMatchObject({ configStatus: null, configContract: null })
  })

  it("stores no report for a revoked registration", async () => {
    await heartbeat({ hostname: "revoked-laptop", agentType: "tui", configContract: 1 })
    const writes = registrationWrites()
    expect(writes.length).toBeGreaterThan(0)
    for (const write of writes) {
      expect(write.values).not.toHaveProperty("configContract")
      expect(write.values).not.toHaveProperty("configStatus")
    }
  })

  it("returns 401 without authentication and the gate's 403 without storing a report", async () => {
    access.signOut()
    expect((await heartbeat({ agentType: "tui", configContract: 1 })).status).toBe(401)
    access.signIn(principal({ userId: HOME_SUBJECT }))
    gateState.result = { kind: "respond", response: new Response("{}", { status: 403 }) }
    expect((await heartbeat({ hostname: "known-laptop", agentType: "desktop", configContract: 1 })).status).toBe(403)
    expect(registrationWrites()).toEqual([])
  })

  it("never writes a report onto a foreign tenant's device registration", async () => {
    const credential = generateDeviceCredential()
    fake.tables.agent_registration.push({
      id: FOREIGN_REPORT_AGENT_ID,
      tenantId: FOREIGN_TENANT_ID,
      userId: FOREIGN_DB_USER_ID,
      hostname: "foreign-report-host",
      machineUpn: null,
      revokedAt: null,
      deviceId: credential.id,
      deviceSecretHash: hashDeviceSecret(credential.secret),
      agentType: "tui",
    })
    const res = await POST(
      routeEvent("http://localhost/api/v1/device/heartbeats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          hostname: "foreign-report-host",
          agentVersion: "1.0.0",
          agentType: "tui",
          sessionCount: 0,
          uptimeSeconds: 0,
          configContract: 1,
          device: credential,
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(registrationWrites().some((write) => write.op === "update")).toBe(false)
    const insert = registrationWrites().find((write) => write.op === "insert")
    expect(insert?.values).toMatchObject({ tenantId: HOME_TENANT_ID, userId: HOME_DB_USER_ID, configContract: 1 })
  })

  for (const [label, configContract] of [
    ["a negative", -1],
    ["an over-range", 10_001],
    ["a fractional", 1.5],
    ["a string", "1"],
  ] as const) {
    it(`rejects ${label} config contract with 400 and registers nothing`, async () => {
      const res = await heartbeat({ hostname: "report-host", agentType: "tui", configContract })
      expect(res.status).toBe(400)
      expect(registrationWrites()).toEqual([])
    })
  }
})

describe("POST /api/v1/device/heartbeats console contract", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("advertises the console contract in a header and keeps the closed body unchanged", async () => {
    const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop", configContract: 1 })
    expect(res.status).toBe(200)
    expect(res.headers.get("x-ellmgate-console-contract")).toBe(String(ConsoleContract.CURRENT))
    const body = (await res.json()) as { data: Record<string, unknown> }
    expect(body.data).not.toHaveProperty("consoleContract")
    expect(DeviceHeartbeat.ResponseBody.safeParse(body).success).toBe(true)
  })

  it("never refuses a heartbeat because the client is newer or older than the console", async () => {
    for (const engineVersion of ["0.1.0", "99.0.0"]) {
      for (const configContract of [0, 10_000]) {
        const res = await heartbeat({ hostname: "known-laptop", agentType: "desktop", engineVersion, configContract })
        expect(res.status).toBe(200)
        expect((await heartbeatData(res)).blocked).toBe(false)
      }
    }
  })
})

describe("POST /api/v1/device/heartbeats elevated execution report", () => {
  beforeEach(() => {
    fake.writes.length = 0
    authState.clientId = undefined
    evaluatorState.blocking = null
    gateState.result = CONTINUE
    access.signIn(principal({ userId: HOME_SUBJECT }))
  })

  it("stores the latest elevation report on the registration", async () => {
    const res = await heartbeat({
      hostname: "elevated-host",
      agentType: "tui",
      execution: { elevated: true, kinds: ["root", "capabilities"] },
    })
    expect(res.status).toBe(200)
    const insert = fake.writes.find((write) => write.op === "insert")?.values as Record<string, unknown>
    expect(insert.executionElevated).toBe(true)
    expect(insert.executionKinds).toEqual(["root", "capabilities"])
    expect(insert.executionReportedAt).toBeInstanceOf(Date)
  })

  it("clears the report when an older engine sends none", async () => {
    const res = await heartbeat({ hostname: "plain-host", agentType: "tui" })
    expect(res.status).toBe(200)
    const insert = fake.writes.find((write) => write.op === "insert")?.values as Record<string, unknown>
    expect(insert.executionElevated).toBeNull()
    expect(insert.executionReportedAt).toBeNull()
  })

  it("refuses an execution report with an unknown privilege kind", async () => {
    const res = await heartbeat({ hostname: "bad-host", agentType: "tui", execution: { elevated: true, kinds: ["god"] } })
    expect(res.status).toBe(400)
  })
})
