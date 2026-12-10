import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ApiError } from "#lib/server/api-utils.ts"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"
import { AuditReport } from "@vindcom/platform-core/device-api/audit-report"
import { createDeviceAuditSigner } from "@vindcom/platform-core/testing/device-audit-signer"

mockAuditSigningKey()

const TENANT = "a0000000-0000-4000-8000-000000000001"
const USER_ID = "d0000000-0000-4000-8000-000000000004"
const DEVICE = "734c7152057092bf42de8c87720012cd1cc3cdb5faed712403bdc02343caad0d"
const SIGNER = createDeviceAuditSigner(DEVICE, "desktop")
const OTHER = createDeviceAuditSigner(DEVICE, "desktop")
const KEY = SIGNER.key
const HEAD = "a".repeat(64)
const NEXT_HEAD = "b".repeat(64)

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

const state = {
  authenticated: true,
  refusal: null as Response | null,
  purposes: [] as string[],
  headers: {} as Record<string, string>,
  boundCaller: null as string | null,
  chainBoundCaller: null as string | null,
  chain: emptyChain(),
  seeds: [] as Array<Record<string, unknown>>,
  saves: [] as Array<Record<string, unknown>>,
  keys: [] as Array<Record<string, unknown>>,
  rows: [] as Array<Record<string, unknown>>,
}

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => {
    if (!state.authenticated) throw new ApiError(401, "Authentication required")
    return { tenantId: TENANT, userId: "idp-subject", email: "token@corp.example", roles: [], session: null }
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({ id: USER_ID, email: "member@corp.example", displayName: "M", suspendedAt: null }),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    state.purposes.push(purpose)
    return state.refusal
      ? { kind: "respond", response: state.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: state.headers }
  },
}))
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))
mock.module("#lib/server/agent-audit-history.ts", () => ({
  deviceBoundCaller: async () => state.boundCaller,
  sequenceHistory: async () => ({ previousMax: null, stored: [] }),
}))
mock.module("#lib/server/device-audit-chain.ts", () => ({
  chainBoundCaller: async () => state.chainBoundCaller,
  lockDeviceChain: async (_writer: unknown, key: Record<string, unknown>, seed: Record<string, unknown>) => {
    state.keys.push(key)
    state.seeds.push(seed)
    return { ...state.chain }
  },
  saveDeviceChain: async (_writer: unknown, _key: unknown, update: Record<string, unknown>) => {
    state.saves.push(update)
  },
}))
function dbMock() {
  return {
    insert: () => ({
      values: async (rows: Array<Record<string, unknown>>) => {
        state.rows.push(...rows)
      },
    }),
  }
}
mock.module("#db", () => ({
  db: dbMock,
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: unknown) => Promise<unknown>) => fn(dbMock()),
}))

const { POST } = await import("./+server")

const unsigned: AuditReport.Body = {
  deviceId: DEVICE,
  agentType: "desktop",
  firstSequence: 10,
  lastSequence: 14,
  records: 5,
  integrityAlerts: 1,
  prev: HEAD,
  head: NEXT_HEAD,
  key: KEY,
}

const signed = (body: Partial<AuditReport.Body>) => SIGNER.signReport({ ...unsigned, ...body })

const report = signed({})

const liveness = { ...unsigned, firstSequence: null, lastSequence: null, records: 0, integrityAlerts: 0, head: null }

function post(body: unknown): Promise<Response> {
  return Promise.resolve(
    POST({
      request: new Request(`http://localhost${AuditReport.PATH}`, {
        method: "POST",
        headers: { authorization: "Bearer agent-token", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    } as never),
  )
}

async function reply(response: Response): Promise<AuditReport.ReplyBody> {
  return AuditReport.ReplyBody.parse(await response.json())
}

beforeEach(() => {
  state.authenticated = true
  state.refusal = null
  state.purposes = []
  state.headers = {}
  state.boundCaller = null
  state.chainBoundCaller = null
  state.chain = { ...emptyChain(), lastSequence: 9, lastHash: HEAD, publicKey: KEY, reportedRecords: 4, findings: 1 }
  state.seeds = []
  state.saves = []
  state.keys = []
  state.rows = []
})

describe("POST /api/v1/device/audit-reports", () => {
  it("refuses an unauthenticated caller with 401 and records nothing", async () => {
    state.authenticated = false
    expect((await post(report)).status).toBe(401)
    expect(state.saves).toEqual([])
    expect(state.rows).toEqual([])
  })

  it("asks the device gate with the audit purpose and returns its refusal", async () => {
    state.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    expect((await post(report)).status).toBe(403)
    expect(state.purposes).toEqual(["audit"])
    expect(state.saves).toEqual([])
  })

  it("records a continuous report as one signed row and advances the head", async () => {
    const response = await post(report)
    expect(response.status).toBe(202)
    expect(await reply(response)).toEqual({ data: { recorded: true } })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(state.rows).toHaveLength(1)
    expect(state.rows[0]).toMatchObject({
      tenantId: TENANT,
      actorId: USER_ID,
      action: "agent.audit.os_log_report",
      resource: "agent_audit",
      signature: expect.any(String),
      details: {
        deviceId: DEVICE,
        agentType: "desktop",
        firstSequence: 10,
        lastSequence: 14,
        records: 5,
        integrityAlerts: 1,
        head: NEXT_HEAD,
        signature: "verified",
        enrollment: "none",
      },
    })
    expect(Object.keys(state.rows[0]?.details as object).sort()).toEqual(
      [
        "agentType",
        "caller",
        "deviceId",
        "enrollment",
        "firstSequence",
        "head",
        "integrityAlerts",
        "lastSequence",
        "records",
        "signature",
      ].sort(),
    )
    expect(state.seeds).toEqual([expect.objectContaining({ delivery: "reports", agentType: "desktop" })])
    expect(state.saves).toEqual([
      expect.objectContaining({
        delivery: "reports",
        agentType: "desktop",
        lastSequence: 14,
        lastHash: NEXT_HEAD,
        publicKey: KEY,
        reportedRecords: 9,
        integrityAlerts: 1,
        findings: 1,
        lastReportAt: expect.any(Date),
      }),
    ])
    expect(state.saves[0]).not.toHaveProperty("lastFinding")
  })

  it("accepts the first report of a device as continuous", async () => {
    state.chain = emptyChain()
    expect((await post(signed({ prev: "c".repeat(64) }))).status).toBe(202)
    expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.os_log_report"])
  })

  it("answers a liveness report with 200 and only marks the device as reporting", async () => {
    const response = await post(liveness)
    expect(response.status).toBe(200)
    expect(await reply(response)).toEqual({ data: { recorded: false } })
    expect(state.rows).toEqual([])
    expect(state.saves).toEqual([
      expect.objectContaining({ delivery: "reports", lastSequence: 9, lastHash: HEAD, lastReportAt: expect.any(Date) }),
    ])
  })

  it("answers a report the console already holds with 200 and records nothing new", async () => {
    const response = await post(signed({ firstSequence: 5, lastSequence: 9, records: 5 }))
    expect(response.status).toBe(200)
    expect(await reply(response)).toEqual({ data: { recorded: false } })
    expect(state.rows).toEqual([])
    expect(state.saves[0]).toMatchObject({ lastSequence: 9, reportedRecords: 4 })
  })

  it("records a gap when the report does not continue the head", async () => {
    const response = await post(signed({ firstSequence: 12, lastSequence: 14, records: 3 }))
    expect(response.status).toBe(202)
    expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.report_gap", "agent.audit.os_log_report"])
    expect(state.rows[0]?.details).toMatchObject({
      deviceId: DEVICE,
      agentType: "desktop",
      expectedSequence: 10,
      firstSequence: 12,
    })
    expect(state.saves[0]).toMatchObject({ findings: 2, lastFinding: "report_gap", lastSequence: 14 })
  })

  it("records a gap when the previous hash does not match the head", async () => {
    await post(signed({ prev: "d".repeat(64) }))
    expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.report_gap", "agent.audit.os_log_report"])
  })

  it("records a key change for a report signed by another key, and keeps the pinned key and the head", async () => {
    const response = await post(OTHER.signReport({ ...unsigned, key: OTHER.key }))
    expect(response.status).toBe(200)
    expect(await reply(response)).toEqual({ data: { recorded: false } })
    expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.key_changed"])
    expect(state.saves[0]).toMatchObject({
      publicKey: KEY,
      lastSequence: 9,
      lastHash: HEAD,
      reportedRecords: 4,
      lastFinding: "key_changed",
      findings: 2,
    })
  })

  it("records an unsigned report as an unverified finding that moves nothing", async () => {
    for (const body of [unsigned, { ...unsigned, key: null }, { ...unsigned, key: OTHER.key }]) {
      state.rows = []
      state.saves = []
      const response = await post(body)
      expect(response.status).toBe(200)
      expect(await reply(response)).toEqual({ data: { recorded: false } })
      expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.report_unverified"])
      expect(state.rows[0]?.details).toMatchObject({ signature: "missing", firstSequence: 10, lastSequence: 14 })
      expect(state.saves[0]).toMatchObject({
        publicKey: KEY,
        lastSequence: 9,
        lastHash: HEAD,
        reportedRecords: 4,
        integrityAlerts: 0,
        findings: 2,
        lastFinding: "report_unverified",
      })
    }
  })

  it("treats a signature that does not hold as unverified, even on an empty chain", async () => {
    state.chain = emptyChain()
    await post({ ...report, head: "c".repeat(64) })
    expect(state.rows.map((row) => row.action)).toEqual(["agent.audit.report_unverified"])
    expect(state.rows[0]?.details).toMatchObject({ signature: "invalid" })
    expect(state.saves[0]).toMatchObject({ publicKey: null, lastSequence: null, lastHash: null })
  })

  it("pins the key of the first verified report", async () => {
    state.chain = emptyChain()
    await post(report)
    expect(state.saves[0]).toMatchObject({ publicKey: KEY, lastSequence: 14 })
  })

  it("refuses a device bound to another account with 403 and records nothing", async () => {
    state.boundCaller = "0".repeat(64)
    expect((await post(report)).status).toBe(403)
    state.boundCaller = null
    state.chainBoundCaller = "1".repeat(64)
    expect((await post(report)).status).toBe(403)
    expect(state.saves).toEqual([])
    expect(state.rows).toEqual([])
  })

  it("scopes the chain row by caller and enrolment", async () => {
    await post(report)
    expect(state.keys[0]).toMatchObject({
      tenantId: TENANT,
      deviceId: DEVICE,
      scope: { caller: expect.stringMatching(/^[0-9a-f]{64}$/), enrollment: "none" },
    })
  })

  it("refuses a body with content, a mismatched count or unknown fields with 400", async () => {
    for (const body of [
      { ...report, events: [] },
      { ...report, records: 4 },
      { ...report, tenantId: TENANT },
      { ...report, agentType: "webui" },
      { ...report, integrityAlerts: 6 },
      { ...report, firstSequence: 0, lastSequence: AuditReport.MAX_RECORDS, records: AuditReport.MAX_RECORDS + 1 },
      { ...report, signature: "not-a-signature" },
    ]) {
      expect((await post(body)).status).toBe(400)
    }
    expect(state.saves).toEqual([])
  })

  it("passes the device gate response headers through", async () => {
    state.headers = { "x-ellmgate-device-cert": "cert" }
    expect((await post(report)).headers.get("x-ellmgate-device-cert")).toBe("cert")
  })

  it("records in every edition: no licence gate or Enterprise loader", () => {
    const source = readFileSync(join(import.meta.dir, "+server.ts"), "utf8")
    expect(source).not.toMatch(/requireAuditTrailLicense|requireLicenseFeature|observability-license|enterprise-loader/)
  })

  it("exports only POST", async () => {
    const handlers = await import("./+server")
    expect(Object.keys(handlers).sort()).toEqual(["POST"])
  })
})
