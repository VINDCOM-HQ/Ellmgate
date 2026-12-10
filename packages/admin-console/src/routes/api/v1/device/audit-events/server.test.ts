import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { createDeviceAuditSigner } from "@vindcom/platform-core/testing/device-audit-signer"

mockAuditSigningKey()

const TENANT = "a0000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f0000000-0000-4000-8000-00000000000f"
const USER_ID = "d0000000-0000-4000-8000-000000000004"

type ChainState = {
  lastSequence: number | null
  lastHash: string | null
  publicKey: string | null
  reportedRecords: number
  integrityAlerts: number
  findings: number
}

function emptyChain(): ChainState {
  return { lastSequence: null, lastHash: null, publicKey: null, reportedRecords: 0, integrityAlerts: 0, findings: 0 }
}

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
  history: {
    previousMax: number | null
    stored: Array<{ sequence: number; eventId: number; occurredAt: string; hash?: string | null }>
  }
  boundCaller: string | null
  chainBoundCaller: string | null
  historyScopes: Array<{ caller: string; enrollment: string }>
  full: boolean
  chain: ChainState
  chainSaves: Array<Record<string, unknown>>
  chainSeeds: Array<Record<string, unknown>>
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
  chainBoundCaller: null,
  historyScopes: [],
  full: true,
  chain: emptyChain(),
  chainSaves: [],
  chainSeeds: [],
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
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))
mock.module("#lib/server/agent-audit-history.ts", () => ({
  deviceBoundCaller: async () => state.boundCaller,
  sequenceHistory: async (_tenantId: string, _deviceId: string, scope: { caller: string; enrollment: string }) => {
    state.historyScopes.push(scope)
    return state.history
  },
}))
mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: async () => state.full }))
mock.module("#lib/server/device-audit-chain.ts", () => ({
  chainBoundCaller: async () => state.chainBoundCaller,
  lockDeviceChain: async (_writer: unknown, _key: unknown, seed: Record<string, unknown>) => {
    state.chainSeeds.push(seed)
    return { ...state.chain }
  },
  saveDeviceChain: async (_writer: unknown, _key: unknown, update: Record<string, unknown>) => {
    state.chainSaves.push(update)
  },
}))
function dbMock() {
  return {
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
  }
}
mock.module("#db", () => ({
  db: dbMock,
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: unknown) => Promise<unknown>) => fn(dbMock()),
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
  state.chainBoundCaller = null
  state.historyScopes = []
  state.full = true
  state.chain = emptyChain()
  state.chainSaves = []
  state.chainSeeds = []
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

describe("POST /api/v1/device/audit-events with signed device records", () => {
  const DEVICE = "734c7152057092bf42de8c87720012cd1cc3cdb5faed712403bdc02343caad0d"
  const signer = createDeviceAuditSigner(DEVICE, "tui")
  const denied = {
    ...SHARED_EVENT,
    machine: { hostname: "redacted", osVersion: "linux x86_64", agentVersion: "1.4.0", agentType: "tui" },
    details: {
      sessionId: "ses_1",
      toolName: "bash",
      ruleSource: "admin",
      pattern: `hkdf-hmac-sha256:v1:${"a".repeat(64)}`,
    },
  }
  const allowed = { ...denied, eventId: 2000, action: "allowed", details: { ...denied.details, latencyMs: 4 } }
  const tamper = {
    ...denied,
    eventId: 3004,
    category: "config",
    action: "integrity_failure",
    details: { reason: "audit_queue_tampered", firstSequence: 1, lastSequence: 2 },
  }

  function signedBatch(records: ReadonlyArray<{ sequence: number; line: string }>) {
    return {
      deviceId: DEVICE,
      agentType: "tui",
      events: records.map((record) => ({ sequence: record.sequence, record: record.line })),
    }
  }

  function details(row: Record<string, unknown> | undefined): Record<string, unknown> {
    return (row?.details ?? {}) as Record<string, unknown>
  }

  it("stores a verified record with its hash, link, key and exact line, and advances the device head", async () => {
    const [first, second] = signer.chain(0, DeviceAuditRecord.GENESIS, [denied, tamper])
    const response = await post(signedBatch([first!, second!]), { "idempotency-key": `${KEY}-signed-1` })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 2, duplicate: 0 } })
    expect(details(state.inserted[0]).deviceRecord).toEqual({
      verification: "verified",
      hash: first?.hash,
      prev: DeviceAuditRecord.GENESIS,
      key: signer.key,
      link: "chain_start",
      line: first?.line,
    })
    expect(details(state.inserted[1]).deviceRecord).toMatchObject({ verification: "verified", link: "linked" })
    expect(details(state.inserted[0]).machine).toEqual({
      osVersion: "linux x86_64",
      agentVersion: "1.4.0",
      agentType: "tui",
    })
    expect(state.integrity).toEqual([])
    expect(state.chainSeeds).toEqual([expect.objectContaining({ delivery: "records", agentType: "tui" })])
    expect(state.chainSaves).toEqual([
      expect.objectContaining({
        delivery: "records",
        lastSequence: 1,
        lastHash: second?.hash,
        publicKey: signer.key,
        integrityAlerts: 1,
        findings: 0,
        lastRecordAt: expect.any(Date),
      }),
    ])
  })

  it("on Community drops allowed tool calls as accepted, strips detail and keeps no line", async () => {
    state.full = false
    const [first, second] = signer.chain(0, DeviceAuditRecord.GENESIS, [allowed, denied])
    const response = await post(signedBatch([first!, second!]), { "idempotency-key": `${KEY}-community` })
    expect(await response.json()).toEqual({ data: { accepted: 2, duplicate: 0 } })
    expect(state.inserted).toHaveLength(1)
    const stored = details(state.inserted[0])
    expect(stored.eventAction).toBe("denied")
    expect(stored.eventDetails).toEqual({ sessionId: "ses_1", toolName: "bash", ruleSource: "admin" })
    expect(stored.machine).toEqual({})
    expect(stored.deviceRecord).toEqual({
      verification: "verified",
      hash: second?.hash,
      prev: first?.hash,
      key: signer.key,
      link: "linked",
    })
    expect(state.chainSaves[0]).toMatchObject({ lastSequence: 1, lastHash: second?.hash })
  })

  it("does not report a gap for records the device reported or that were dropped for edition reasons", async () => {
    const [previous, next] = signer.chain(9, DeviceAuditRecord.GENESIS, [denied, denied])
    state.history = { previousMax: 2, stored: [] }
    state.chain = { ...emptyChain(), lastSequence: 9, lastHash: previous?.hash ?? null, publicKey: signer.key }
    const response = await post(signedBatch([next!]), { "idempotency-key": `${KEY}-reported` })
    expect(response.status).toBe(202)
    expect(state.integrity).toEqual([])
    expect(details(state.inserted[0]).deviceRecord).toMatchObject({ link: "linked" })
  })

  it("records a chain break once for the batch and counts the finding", async () => {
    const [head] = signer.chain(4, DeviceAuditRecord.GENESIS, [denied])
    const broken = signer.record(5, "c".repeat(64), denied)
    state.chain = { ...emptyChain(), lastSequence: 4, lastHash: head?.hash ?? null, publicKey: signer.key, findings: 2 }
    const response = await post(signedBatch([broken]), { "idempotency-key": `${KEY}-break` })
    expect(response.status).toBe(202)
    expect(state.integrity.map((row) => row.action)).toEqual(["agent.audit.chain_break"])
    expect(details(state.integrity[0])).toMatchObject({ deviceId: DEVICE, agentType: "tui", sequences: [5] })
    expect(details(state.integrity[0]).caller).toMatch(/^[0-9a-f]{64}$/)
    expect(details(state.inserted[0]).deviceRecord).toMatchObject({ link: "chain_break", verification: "verified" })
    expect(state.chainSaves[0]).toMatchObject({
      findings: 3,
      lastFinding: "chain_break",
      lastFindingAt: expect.any(Date),
      lastSequence: 5,
    })
  })

  it("records a key change and pins the new key", async () => {
    const replacement = createDeviceAuditSigner(DEVICE, "tui")
    const [head] = signer.chain(4, DeviceAuditRecord.GENESIS, [denied])
    const [next] = replacement.chain(5, head?.hash ?? "", [denied])
    state.chain = { ...emptyChain(), lastSequence: 4, lastHash: head?.hash ?? null, publicKey: signer.key }
    await post(signedBatch([next!]), { "idempotency-key": `${KEY}-key` })
    expect(state.integrity.map((row) => row.action)).toEqual(["agent.audit.key_changed"])
    expect(state.chainSaves[0]).toMatchObject({ publicKey: replacement.key, lastFinding: "key_changed", findings: 1 })
  })

  it("treats a resent record as a duplicate with no finding, and a different record at a known sequence as a fork", async () => {
    const [stored] = signer.chain(3, DeviceAuditRecord.GENESIS, [denied])
    const forked = signer.record(3, DeviceAuditRecord.GENESIS, { ...denied, timestamp: "2027-02-01T00:00:00.000Z" })
    state.chain = { ...emptyChain(), lastSequence: 3, lastHash: stored?.hash ?? null, publicKey: signer.key }
    state.history = {
      previousMax: 3,
      stored: [{ sequence: 3, eventId: 2001, occurredAt: String(SHARED_EVENT.timestamp), hash: stored?.hash ?? null }],
    }
    await post(signedBatch([stored!]), { "idempotency-key": `${KEY}-resent` })
    expect(state.integrity).toEqual([])
    expect(state.chainSaves[0]).toMatchObject({ lastSequence: 3, findings: 0 })
    await post(signedBatch([forked]), { "idempotency-key": `${KEY}-forked` })
    expect(state.integrity.map((row) => row.action).sort()).toEqual([
      "agent.audit.chain_break",
      "agent.audit.sequence_reused",
    ])
  })

  it("stores a record with a bad signature as invalid with only its event summary, and keeps going", async () => {
    const [first, second] = signer.chain(0, DeviceAuditRecord.GENESIS, [denied, denied])
    const tampered = (first?.line ?? "").replace('"toolName":"bash"', '"toolName":"bish"')
    const response = await post(signedBatch([{ sequence: 0, line: tampered }, second!]), {
      "idempotency-key": `${KEY}-tampered`,
    })
    expect(await response.json()).toEqual({ data: { accepted: 2, duplicate: 0 } })
    const invalid = state.inserted[0]
    expect(invalid?.action).toBe("agent.tool_call.denied")
    expect(invalid?.resource).toBe("agent_pep")
    expect(details(invalid).deviceRecord).toEqual({ verification: "invalid", problem: "bad_signature" })
    expect(details(invalid).eventDetails).toEqual({})
    expect(JSON.stringify(invalid)).not.toContain("bish")
    expect(details(state.inserted[1]).deviceRecord).toMatchObject({ verification: "verified", link: "unlinked" })
    expect(state.chainSaves[0]).toMatchObject({ lastSequence: 1, lastHash: second?.hash })
  })

  it("stores an unreadable record as agent.audit.record_invalid on the audit resource", async () => {
    const response = await post(signedBatch([{ sequence: 7, line: "not a device record" }]), {
      "idempotency-key": `${KEY}-unreadable`,
    })
    expect(await response.json()).toEqual({ data: { accepted: 1, duplicate: 0 } })
    expect(state.inserted[0]).toMatchObject({ action: "agent.audit.record_invalid", resource: "agent_audit" })
    expect(details(state.inserted[0])).toMatchObject({
      deviceId: DEVICE,
      sequence: 7,
      deviceRecord: { verification: "invalid", problem: "malformed" },
    })
    expect(state.chainSaves[0]).toMatchObject({ lastSequence: null, lastHash: null })
  })

  it("marks a record for another device as mismatched rather than refusing the batch", async () => {
    const stranger = createDeviceAuditSigner("e".repeat(64), "tui").record(0, DeviceAuditRecord.GENESIS, denied)
    const response = await post(signedBatch([stranger]), { "idempotency-key": `${KEY}-stranger` })
    expect(response.status).toBe(202)
    expect(details(state.inserted[0]).deviceRecord).toEqual({ verification: "invalid", problem: "mismatched" })
  })

  it("keeps no line when the record carries a field the console withholds", async () => {
    const signIn = {
      ...denied,
      eventId: 1001,
      category: "auth",
      action: "login_failure",
      details: { reason: "sign_in_rejected", email: "person@example.com" },
    }
    const [record] = signer.chain(0, DeviceAuditRecord.GENESIS, [signIn])
    await post(signedBatch([record!]), { "idempotency-key": `${KEY}-withheld` })
    const stored = details(state.inserted[0])
    expect(stored.deviceRecord).toMatchObject({ verification: "verified", link: "chain_start" })
    expect(stored.deviceRecord).not.toHaveProperty("line")
    expect(JSON.stringify(state.inserted[0])).not.toContain("person@example.com")
  })

  it("marks legacy entries unsigned", async () => {
    await post({ ...batch, deviceId: DEVICE }, { "idempotency-key": `${KEY}-legacy` })
    expect(details(state.inserted[0]).deviceRecord).toEqual({ verification: "unsigned" })
    expect(state.chainSaves[0]).toMatchObject({ lastSequence: null, delivery: "records" })
  })

  it("refuses a device whose OS log reports are bound to another account", async () => {
    state.chainBoundCaller = "0".repeat(64)
    const response = await post(batch, { "idempotency-key": `${KEY}-chain-bound` })
    expect(response.status).toBe(403)
    expect(state.inserted).toEqual([])
    expect(state.chainSaves).toEqual([])
  })
})
