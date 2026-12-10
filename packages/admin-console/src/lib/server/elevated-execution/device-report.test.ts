import { beforeEach, describe, expect, it, mock } from "bun:test"
import { HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualRoles from "#lib/server/subject-role-resolution.ts"
import * as actualResolve from "./resolve"

const USER = "b1000000-0000-4000-8000-0000000000a1"
const ACTIVATION = "d1000000-0000-4000-8000-0000000000a1"
const ALERTED_ACTIVATION = "d2000000-0000-4000-8000-0000000000a2"
const AGENT = "a7000000-0000-4000-8000-0000000000a1"
const NOW = new Date("2026-12-09T12:00:00.000Z")

const fake = createFakeDb({
  audit_trail: [
    {
      id: "aa000000-0000-4000-8000-000000000001",
      tenantId: HOME_TENANT_ID,
      action: "elevated_execution_without_exception",
      resourceId: ALERTED_ACTIVATION,
      createdAt: new Date("2026-12-09T06:00:00.000Z"),
    },
  ],
})

const audits: Array<Record<string, unknown> | undefined> = []
const state: { mode: "refuse" | "approve" | "allow"; resolved: number } = { mode: "refuse", resolved: 0 }

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/subject-role-resolution.ts", () => ({
  ...actualRoles,
  resolveMatchedRoleIdsForSubject: async () => [],
}))
mock.module("./resolve", () => ({
  ...actualResolve,
  resolveElevatedExecution: async () => {
    state.resolved += 1
    return {
      managed: { mode: state.mode, privilegeEscalation: "deny", boundTo: { subject: USER, deviceKeyThumbprint: null } },
      decidedBy: null,
      activationId: ACTIVATION,
      etagPart: "",
    }
  },
}))

const { alertElevatedWithoutException, ELEVATED_WITHOUT_EXCEPTION_ACTION } = await import("./device-report")

const auth = { tenantId: HOME_TENANT_ID, userId: "idp|user", email: "user@corp.example", roles: [], session: null }

function report(overrides: Record<string, unknown> = {}) {
  return {
    auth,
    request: new Request("http://localhost/api/v1/device/heartbeats", { method: "POST" }),
    userId: USER,
    agentId: AGENT,
    enrollment: { activation: { id: ACTIVATION, deviceKeyThumbprint: "D".repeat(43) }, userKey: null },
    execution: { elevated: true, kinds: ["root"] as const },
    reportedHostname: "build-01",
    now: NOW,
    ...overrides,
  } as Parameters<typeof alertElevatedWithoutException>[0]
}

beforeEach(() => {
  audits.length = 0
  state.mode = "refuse"
  state.resolved = 0
})

describe("alertElevatedWithoutException", () => {
  it("records an alert for an elevated device with no exception", async () => {
    expect(await alertElevatedWithoutException(report())).toBe(true)
    expect(audits).toEqual([
      expect.objectContaining({
        action: ELEVATED_WITHOUT_EXCEPTION_ACTION,
        resource: "enrollment_activation",
        resourceId: ACTIVATION,
        details: { kinds: ["root"], agentRegistrationId: AGENT },
      }),
    ])
  })

  it("does nothing when the device is not elevated or did not report", async () => {
    expect(await alertElevatedWithoutException(report({ execution: { elevated: false, kinds: [] } }))).toBe(false)
    expect(await alertElevatedWithoutException(report({ execution: undefined }))).toBe(false)
    expect(state.resolved).toBe(0)
    expect(audits).toEqual([])
  })

  it("does nothing when an exception allows the person on the device", async () => {
    state.mode = "allow"
    expect(await alertElevatedWithoutException(report())).toBe(false)
    expect(audits).toEqual([])
  })

  it("records at most one alert per device per day", async () => {
    const enrollment = { activation: { id: ALERTED_ACTIVATION, deviceKeyThumbprint: "D".repeat(43) }, userKey: null }
    expect(await alertElevatedWithoutException(report({ enrollment }))).toBe(false)
    expect(audits).toEqual([])
  })

  it("keys an unenrolled device by its registration", async () => {
    const enrollment = { activation: null, userKey: null }
    expect(await alertElevatedWithoutException(report({ enrollment }))).toBe(true)
    expect(audits[0]).toMatchObject({ resource: "agent_registration", resourceId: AGENT })
  })
})
