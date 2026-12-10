import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const KEY = Bun.randomUUIDv7()
const OTHER_KEY = Bun.randomUUIDv7()
let licensed = true
let editionPresent = true
const recorded: Array<{ tenantId: string; userId: string; enrollmentId: string | null; hostname: string }> = []
const audits: number[] = []
const notified: Array<{ deviceId: string; count: number }> = []
let notice: { tenantId: string; deviceId: string; hostname: string; userEmail: string; findings: unknown[] } | null =
  null
let notifyFails = false

let authenticated = true
let suspended = false
let provisioned = true
const ACTIVATION = "e1000000-0000-4000-8000-000000000001"
const gate: { purposes: string[]; refusal: Response | null; activation: { id: string } | null } = {
  purposes: [],
  refusal: null,
  activation: null,
}

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
import * as actualAgentCaller from "#lib/server/agent-caller.ts"
mock.module("#lib/server/agent-caller.ts", () => ({
  ...actualAgentCaller,
  findAgentCallerUser: async () =>
    provisioned ? { id: "user-1", suspendedAt: suspended ? new Date() : null } : undefined,
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    gate.purposes.push(purpose)
    return gate.refusal
      ? { kind: "respond", response: gate.refusal }
      : { kind: "continue", activation: gate.activation, userKey: null, responseHeaders: {} }
  },
}))
import * as actualAudit from "#lib/server/audit.ts"
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_a: unknown, _r: unknown, status: number) => audits.push(status),
}))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features: {} }),
  hasLicenseFeature: () => licensed,
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      recordReport: async (input: {
        tenantId: string
        userId: string
        enrollmentId: string | null
        report: { hostname: string }
      }) => {
        recorded.push({
          tenantId: input.tenantId,
          userId: input.userId,
          enrollmentId: input.enrollmentId,
          hostname: input.report.hostname,
        })
        return notice
      },
      notifyNewFindings: async (given: { deviceId: string; findings: unknown[] }, host: { mail: unknown }) => {
        expect(host.mail).toBeDefined()
        notified.push({ deviceId: given.deviceId, count: given.findings.length })
        if (notifyFails) throw new Error("mail down")
      },
    }
  },
}))

const { POST } = await import("./+server")

function report(hostname: string) {
  return {
    schemaVersion: 2,
    catalogueVersion: "2026.11.1",
    inventory: "full",
    hostname,
    platform: "linux",
    scannedAt: "2026-10-26T00:00:00.000Z",
    sources: ["cli_tool", "model_file"],
    truncated: false,
    findings: [
      {
        componentId: "cli.ollama.ollama",
        catalogueId: "cli.ollama.ollama",
        name: "Ollama CLI",
        vendor: "Ollama",
        source: "cli_tool",
        firstSeenAt: "2026-10-01T00:00:00.000Z",
      },
    ],
  }
}

const post = (body: unknown, key: string | null = KEY, extra: Record<string, string> = {}) =>
  POST({
    request: new Request("http://localhost/api/v1/device/shadow-ai", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }), ...extra },
      body: JSON.stringify(body),
    }),
  } as never) as Promise<Response>

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe("POST /api/v1/device/shadow-ai", () => {
  beforeEach(() => {
    licensed = true
    editionPresent = true
    authenticated = true
    suspended = false
    provisioned = true
    gate.purposes = []
    gate.refusal = null
    gate.activation = null
    recorded.length = 0
    notified.length = 0
    notice = null
    notifyFails = false
    audits.length = 0
    useDedupeStore(createMemoryDedupeStore())
  })

  it("accepts the report with 202, the plain hostname and an audit entry", async () => {
    const response = await post(report("dev-laptop-01"))
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { accepted: 1 } })
    expect(recorded).toEqual([
      { tenantId: "tenant-1", userId: "user-1", enrollmentId: null, hostname: "dev-laptop-01" },
    ])
    expect(audits).toEqual([202])
    expect(gate.purposes).toEqual(["audit"])
  })

  it("records the report against the console user the caller identity resolves to, not the raw subject", async () => {
    expect((await post(report("dev-laptop-01"))).status).toBe(202)
    expect(recorded[0]?.userId).toBe("user-1")
  })

  it("answers 404 when the caller has no console user yet and records nothing", async () => {
    provisioned = false
    const response = await post(report("dev-laptop-01"))
    expect(response.status).toBe(404)
    expect(recorded).toEqual([])
    expect(audits).toEqual([])
  })

  it("records the server-verified enrolment id, never one the device claims", async () => {
    gate.activation = { id: ACTIVATION }
    expect((await post(report("dev-laptop-01"))).status).toBe(202)
    expect(recorded[0]?.enrollmentId).toBe(ACTIVATION)
  })

  it("refuses the retired first report version", async () => {
    const retired = { hostname: "plain", findings: [], scannedAt: "2026-10-26T00:00:00.000Z", platform: "linux" }
    expect((await post(retired)).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("refuses a finding from a source the report did not scan", async () => {
    expect((await post({ ...report("plain"), sources: ["model_file"] })).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("answers 401 without a device bearer", async () => {
    authenticated = false
    expect((await post(report("plain"))).status).toBe(401)
    expect(recorded).toEqual([])
  })

  it("passes the enrolled-device gate refusal through unchanged", async () => {
    gate.refusal = Response.json({ error: { code: "enrolled_device_required" } }, { status: 403 })
    expect((await post(report("plain"))).status).toBe(403)
    expect(recorded).toEqual([])
  })

  it("refuses a suspended account with 403", async () => {
    suspended = true
    expect((await post(report("plain"))).status).toBe(403)
    expect(recorded).toEqual([])
  })

  it("rejects an unknown top-level key before anything is recorded", async () => {
    expect((await post({ ...report("plain"), uploadedBy: "someone" })).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("rejects an unknown key inside a finding before anything is recorded", async () => {
    const finding = { ...report("plain").findings[0], path: "/home/someone/.ollama" }
    expect((await post({ ...report("plain"), findings: [finding] })).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("rejects an invalid body before anything is recorded", async () => {
    expect((await post({ hostname: "" })).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("refuses a report without the shadowAi licence with 403 license_required", async () => {
    licensed = false
    const response = await post(report("plain"))
    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.error.code).toBe("license_required")
    expect(body.error.details).toEqual({ requirement: "feature", feature: "shadowAi" })
    expect(recorded).toEqual([])
  })

  it("returns 403 license_required when the Enterprise package is absent", async () => {
    editionPresent = false
    const response = await post(report("plain"))
    expect(response.status).toBe(403)
    expect(await code(response)).toBe("license_required")
    expect(recorded).toEqual([])
  })

  it("requires a valid Idempotency-Key before anything is recorded", async () => {
    const missing = await post(report("plain"), null)
    expect(missing.status).toBe(400)
    expect(await code(missing)).toBe("idempotency_key_required")
    const malformed = await post(report("plain"), "not a key")
    expect(malformed.status).toBe(400)
    expect(await code(malformed)).toBe("invalid_idempotency_key")
    expect(recorded).toEqual([])
  })

  it("answers a replay with 200 and the first reply, and records the report once", async () => {
    expect((await post(report("plain"))).status).toBe(202)
    const replay = await post(report("plain"))
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ data: { accepted: 1 } })
    expect(recorded).toHaveLength(1)
    expect(audits).toEqual([202])
  })

  it("refuses the same key with a different report with 409 idempotency_key_reused", async () => {
    expect((await post(report("plain"))).status).toBe(202)
    const reused = await post(report("other"))
    expect(reused.status).toBe(409)
    expect(await code(reused)).toBe("idempotency_key_reused")
    expect(recorded).toHaveLength(1)
  })

  it("keeps each caller's keys apart, so one device cannot replay another's report", async () => {
    expect((await post(report("plain"), OTHER_KEY)).status).toBe(202)
    expect((await post(report("plain"), KEY)).status).toBe(202)
    expect(recorded).toHaveLength(2)
  })

  it("refuses an oversized report with 413 before parsing it", async () => {
    const response = await post(report("plain"), KEY, { "content-length": String(1_048_576) })
    expect(response.status).toBe(413)
    expect(recorded).toEqual([])
  })

  it("refuses a body that is not JSON with 400", async () => {
    const response = await POST({
      request: new Request("http://localhost/api/v1/device/shadow-ai", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": KEY },
        body: "{ nope",
      }),
    } as never)
    expect(response.status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("raises alerts for new findings needing action without waiting, and never fails the report for them", async () => {
    notice = {
      tenantId: "tenant-1",
      deviceId: "d1",
      hostname: "dev-laptop",
      userEmail: "dev@example.test",
      findings: [{ componentId: "cli.ollama.ollama" }],
    }
    notifyFails = true
    const response = await post(report("alert-host"), Bun.randomUUIDv7())
    expect(response.status).toBe(202)
    await Promise.resolve()
    expect(notified).toEqual([{ deviceId: "d1", count: 1 }])
  })

  it("raises no alert when the report adds nothing that needs action, or is a replay", async () => {
    const key = Bun.randomUUIDv7()
    expect((await post(report("quiet-host"), key)).status).toBe(202)
    notice = {
      tenantId: "tenant-1",
      deviceId: "d1",
      hostname: "quiet-host",
      userEmail: "x@example.test",
      findings: [{}],
    }
    expect((await post(report("quiet-host"), key)).status).toBe(200)
    expect(notified).toEqual([])
  })
})
