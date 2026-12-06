import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-4000-8000-00000000000f"
const USER_ID = "d0000000-0000-4000-8000-000000000004"

const state: {
  authenticated: boolean
  purposes: string[]
  refusal: Response | null
  suspended: boolean
  provisioned: boolean
  licenceChecks: string[]
  headers: Record<string, string>
  inserted: Array<Record<string, unknown>>
  integrity: Array<Record<string, unknown>>
  history: { previousMax: number | null; stored: Array<{ sequence: number; eventId: number; occurredAt: string }> }
  boundCaller: string | null
  historyScopes: Array<{ caller: string; enrollment: string }>
} = {
  authenticated: true,
  purposes: [],
  refusal: null,
  suspended: false,
  provisioned: true,
  licenceChecks: [],
  headers: {},
  inserted: [],
  integrity: [],
  history: { previousMax: null, stored: [] },
  boundCaller: null,
  historyScopes: [],
}

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "idp-subject", email: "token@corp.example", roles: [], session: null }
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () =>
    state.provisioned
      ? {
          id: USER_ID,
          email: "member@corp.example",
          displayName: "Member",
          suspendedAt: state.suspended ? new Date() : null,
        }
      : undefined,
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    state.purposes.push(purpose)
    return state.refusal
      ? { kind: "respond", response: state.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: state.headers }
  },
}))
function refuseLicence(feature: string): never {
  state.licenceChecks.push(feature)
  throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
}

mock.module("#lib/server/observability-license.ts", () => ({
  requireAuditTrailLicense: async () => refuseLicence("auditTrail"),
  isAuditTrailLicensed: async () => false,
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => refuseLicence(feature),
  getEffectiveLicenseContext: async () => ({ edition: "community", features: {} }),
  hasLicenseFeature: () => false,
}))
mock.module("#lib/server/enterprise-loader.ts", () => ({
  isEnterpriseEditionRequired: (error: unknown) => error instanceof EnterpriseEditionRequired,
  loadEnterpriseAudit: async () => {
    throw new EnterpriseEditionRequired()
  },
}))
mock.module("#lib/server/agent-audit.ts", () => ({
  buildAuditRows: (
    actor: {
      tenantId: string
      actorId: string
      actorEmail: string
      deviceScope?: { caller: string; enrollment: string }
    },
    batch: { deviceId: string; events: Array<{ sequence: number }> },
  ) =>
    batch.events.map((entry) => ({
      tenantId: actor.tenantId,
      actorId: actor.actorId,
      actorEmail: actor.actorEmail,
      details: { deviceId: batch.deviceId, sequence: entry.sequence, ...actor.deviceScope },
    })),
}))
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))
mock.module("#lib/server/agent-audit-history.ts", () => ({
  deviceBoundCaller: async () => state.boundCaller,
  sequenceHistory: async (_tenantId: string, _deviceId: string, scope: { caller: string; enrollment: string }) => {
    state.historyScopes.push(scope)
    return state.history
  },
}))
mock.module("#db", () => ({
  db: () => ({
    insert: () => ({
      values: (rows: Array<Record<string, unknown>>) => ({
        then: (resolve: (value: undefined) => void) => {
          state.integrity.push(...rows)
          resolve(undefined)
        },
        onConflictDoNothing: () => ({
          returning: async () => {
            state.inserted.push(...rows)
            return rows.map((_row, index) => ({ id: String(index) }))
          },
        }),
      }),
    }),
  }),
}))

const { POST } = await import("./+server")

const SharedFixture = z.object({ valid: z.array(z.object({ value: z.record(z.string(), z.unknown()) })).min(2) })
const SHARED_VALID = SharedFixture.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../../../../platform-core/test/fixtures/device-api/audit-batch.json"),
      "utf8",
    ),
  ),
).valid
const SHARED_BATCH = SHARED_VALID[0]?.value
const SHARED_CLIENT_BATCH = SHARED_VALID[1]?.value
const SharedEvent = z.object({ events: z.array(z.object({ event: z.record(z.string(), z.unknown()) })).min(1) })
const SHARED_EVENT = SharedEvent.parse(SHARED_BATCH).events[0]?.event ?? {}

function entry(sequence: number) {
  return { sequence, event: { ...SHARED_EVENT, tenantId: FOREIGN_TENANT } }
}

const batch = { deviceId: "device-1", agentType: "tui", events: [entry(0)] }
const KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90"

function post(body: unknown = batch, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    POST({
      request: new Request("http://localhost/api/v1/device/audit-events", {
        method: "POST",
        headers: {
          authorization: "Bearer agent-token",
          "content-type": "application/json",
          "idempotency-key": KEY,
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    } as never),
  )
}

beforeEach(() => {
  state.authenticated = true
  state.purposes = []
  state.refusal = null
  state.suspended = false
  state.provisioned = true
  state.licenceChecks = []
  state.headers = {}
  state.inserted = []
  state.integrity = []
  state.history = { previousMax: null, stored: [] }
  state.boundCaller = null
  state.historyScopes = []
  useDedupeStore(createMemoryDedupeStore())
})

describe("POST /api/v1/device/audit-events", () => {
  it("refuses an unauthenticated caller with 401 and records nothing", async () => {
    state.authenticated = false
    expect((await post()).status).toBe(401)
    expect(state.purposes).toEqual([])
    expect(state.inserted).toEqual([])
  })

  it("asks the device gate with the audit proof purpose", async () => {
    expect((await post()).status).toBe(202)
    expect(state.purposes).toEqual(["audit"])
  })

  it("returns the device gate refusal and records nothing", async () => {
    state.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    const response = await post()
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe("enrolled_device_required")
    expect(state.inserted).toEqual([])
  })

  it("refuses a suspended account with 403 before the device gate", async () => {
    state.suspended = true
    expect((await post()).status).toBe(403)
    expect(state.purposes).toEqual([])
    expect(state.inserted).toEqual([])
  })

  it("records device audit events on Community, with no Enterprise licence or package", async () => {
    const response = await post()
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1, duplicate: 0 } })
    expect(state.licenceChecks).toEqual([])
    expect(state.inserted).toHaveLength(1)
  })

  it("parses the batch with the Community schema, so a malformed event is refused with 400", async () => {
    const malformed = { ...batch, events: [{ sequence: 0, event: { ...SHARED_EVENT, action: "exfiltrated" } }] }
    expect((await post(malformed)).status).toBe(400)
    const wrongClient = { ...batch, agentType: "webui" }
    expect((await post(wrongClient, { "idempotency-key": `${KEY}-client` })).status).toBe(400)
    expect(state.inserted).toEqual([])
  })

  it("records Desktop and VS Code sign-in and security events the engine forwards, under the token actor", async () => {
    const response = await post(SHARED_CLIENT_BATCH, { "idempotency-key": `${KEY}-client-events` })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 4, duplicate: 0 } })
    expect(state.inserted).toHaveLength(4)
  })

  it("refuses an event whose id names another action, so a sign-in failure cannot be filed as a success", async () => {
    const parsed = SharedEvent.parse(SHARED_CLIENT_BATCH)
    const forged = { ...parsed, events: [{ sequence: 0, event: { ...parsed.events[0]?.event, eventId: 1000 } }] }
    const response = await post({ ...SHARED_CLIENT_BATCH, ...forged }, { "idempotency-key": `${KEY}-forged` })
    expect(response.status).toBe(400)
    expect(state.inserted).toEqual([])
  })

  it("records a sequence gap for the device as a security event, without refusing the batch", async () => {
    state.history = { previousMax: 2, stored: [] }
    const response = await post({ ...batch, events: [entry(6)] }, { "idempotency-key": `${KEY}-gap` })
    expect(response.status).toBe(202)
    expect(state.integrity).toHaveLength(1)
    expect(state.integrity[0]?.action).toBe("agent.audit.sequence_gap")
    expect(state.integrity[0]?.tenantId).toBe(TENANT)
    expect(state.integrity[0]?.details).toMatchObject({ deviceId: "device-1", firstSequence: 3, lastSequence: 5 })
  })

  it("records a reused sequence that carries a different event", async () => {
    state.history = { previousMax: 0, stored: [{ sequence: 0, eventId: 2000, occurredAt: "2020-01-01T00:00:00.000Z" }] }
    const response = await post(batch, { "idempotency-key": `${KEY}-reused` })
    expect(response.status).toBe(202)
    expect(state.integrity.map((row) => row.action)).toEqual(["agent.audit.sequence_reused"])
  })

  it("records a fresh sequence below the device's highest as a regression", async () => {
    state.history = { previousMax: 9, stored: [] }
    const response = await post({ ...batch, events: [entry(4)] }, { "idempotency-key": `${KEY}-regressed` })
    expect(response.status).toBe(202)
    expect(state.integrity.map((row) => row.action)).toEqual(["agent.audit.sequence_regressed"])
    expect(state.integrity[0]?.details).toMatchObject({ deviceId: "device-1", sequences: [4] })
  })

  it("binds the device to the first caller: a device already bound to another account is refused with 403", async () => {
    state.boundCaller = "0".repeat(64)
    const response = await post(batch, { "idempotency-key": `${KEY}-bound` })
    expect(response.status).toBe(403)
    expect(JSON.stringify(await response.json())).toContain("audit_device_bound_elsewhere")
    expect(state.inserted).toEqual([])
    expect(state.integrity).toEqual([])
    expect(state.historyScopes).toEqual([])
  })

  it("accepts the bound caller, scopes the history by caller and enrolment and stores both on the rows", async () => {
    const first = await post(batch, { "idempotency-key": `${KEY}-bind-first` })
    expect(first.status).toBe(202)
    const scope = state.historyScopes[0]
    expect(scope?.caller).toMatch(/^[0-9a-f]{64}$/)
    expect(scope?.enrollment).toBe("none")
    expect(state.inserted[0]?.details).toMatchObject({ caller: scope?.caller, enrollment: "none" })
    state.boundCaller = scope?.caller ?? null
    const again = await post({ ...batch, events: [entry(1)] }, { "idempotency-key": `${KEY}-bind-again` })
    expect(again.status).toBe(202)
  })

  it("records nothing extra for the next sequence or a resent batch", async () => {
    state.history = { previousMax: null, stored: [] }
    await post(batch, { "idempotency-key": `${KEY}-first` })
    expect(state.integrity).toEqual([])
  })

  it("keeps the route free of any licence gate or Enterprise loader", () => {
    const source = readFileSync(join(import.meta.dir, "+server.ts"), "utf8")
    expect(source).not.toMatch(/requireAuditTrailLicense|requireLicenseFeature|observability-license|enterprise-loader/)
  })

  it("rejects an invalid batch with 400", async () => {
    expect((await post({ deviceId: "device-1", agentType: "tui", events: [] })).status).toBe(400)
    expect((await post({ ...batch, tenantId: FOREIGN_TENANT }, { "idempotency-key": `${KEY}-other` })).status).toBe(400)
    expect(state.inserted).toEqual([])
  })

  it("refuses a batch without an Idempotency-Key before storing anything", async () => {
    const response = await Promise.resolve(
      POST({
        request: new Request("http://localhost/api/v1/device/audit-events", {
          method: "POST",
          headers: { authorization: "Bearer agent-token", "content-type": "application/json" },
          body: JSON.stringify(batch),
        }),
      } as never),
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("idempotency_key_required")
    expect(state.inserted).toEqual([])
  })

  it("refuses a malformed Idempotency-Key", async () => {
    const response = await post(batch, { "idempotency-key": "short" })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe("invalid_idempotency_key")
    expect(state.inserted).toEqual([])
  })

  it("answers a replay of the same batch with 200 and the original body, storing it once", async () => {
    const first = await post()
    expect(first.status).toBe(202)
    const replay = await post()
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ data: { accepted: 1, duplicate: 0 } })
    expect(state.inserted).toHaveLength(1)
  })

  it("refuses the same key with a different batch with 409 idempotency_key_reused", async () => {
    expect((await post()).status).toBe(202)
    const reused = await post({ ...batch, events: [entry(1)] })
    expect(reused.status).toBe(409)
    expect((await reused.json()).error.code).toBe("idempotency_key_reused")
    expect(state.inserted).toHaveLength(1)
  })

  it("records under the token tenant and the resolved user, never a tenant named in the events", async () => {
    const response = await post()
    expect(response.status).toBe(202)
    const body = DeviceAuditBatch.AcceptedBody.parse(await response.json())
    expect(body).toEqual({ data: { accepted: 1, duplicate: 0 } })
    expect(state.inserted).toEqual([
      expect.objectContaining({ tenantId: TENANT, actorId: USER_ID, actorEmail: "member@corp.example" }),
    ])
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("records an unprovisioned caller under the tenant actor with the token email", async () => {
    state.provisioned = false
    expect((await post()).status).toBe(202)
    expect(state.inserted).toEqual([
      expect.objectContaining({ tenantId: TENANT, actorId: TENANT, actorEmail: "token@corp.example" }),
    ])
  })

  it("passes the device gate response headers through", async () => {
    state.headers = { "x-ellmgate-device-cert": "cert" }
    expect((await post()).headers.get("x-ellmgate-device-cert")).toBe("cert")
  })

  it("refuses a browser session cookie without a bearer, so a cross-site form cannot post audit events", async () => {
    state.authenticated = false
    const response = await Promise.resolve(
      POST({
        request: new Request("http://localhost/api/v1/device/audit-events", {
          method: "POST",
          headers: { cookie: "session=browser-session", "content-type": "application/json" },
          body: JSON.stringify(batch),
        }),
      } as never),
    )
    expect(response.status).toBe(401)
    expect(state.inserted).toEqual([])
  })

  it("exports only POST, so no other method is reachable", async () => {
    const handlers = await import("./+server")
    expect(Object.keys(handlers).sort()).toEqual(["POST"])
  })
})
