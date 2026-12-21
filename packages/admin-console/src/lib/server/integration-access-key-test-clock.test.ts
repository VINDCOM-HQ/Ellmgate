import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import { startTestClock, type TestClockHarness } from "@vindcom/admin-console-core/clock.test-support"
import type { IntegrationKeyRecord } from "./integration-access-key"

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000

const { integrationKeyIsUsable, integrationKeyTokenIsUsable, rotationReceiptIsPurgeable } = await import(
  "./integration-access-key"
)

function keyRow(overrides: Partial<IntegrationKeyRecord>): IntegrationKeyRecord {
  const created = new Date(Date.now() - HOUR_MS)
  return {
    id: "key-1",
    tenantId: "tenant-1",
    actingUserId: "user-1",
    assignedUserId: null,
    agentRegistrationId: null,
    tokenHash: "current-hash",
    previousTokenHash: null,
    previousTokenExpiresAt: null,
    selfRotationEnabled: false,
    rotationIntervalHours: null,
    rotationReceiptIdempotencyKey: null,
    rotationReceiptOverlapSeconds: null,
    rotationReceiptTokenEnc: null,
    rotationReceiptExpiresAt: null,
    label: "n8n",
    roleIds: [],
    allowedModelIds: [],
    expiresAt: null,
    revoked: false,
    ipAllowlist: [],
    mcpServerNames: [],
    allowClientDeclaredTools: false,
    clientExecutionRules: [],
    rateLimitRpm: null,
    createdBy: "admin-1",
    createdByEmail: null,
    createdAt: created,
    updatedAt: created,
    rotatedAt: null,
    ...overrides,
  }
}

let clock: TestClockHarness

beforeEach(() => {
  clock = startTestClock()
})

afterEach(() => {
  clock.restore()
})

describe("integration access keys under the test clock", () => {
  it("a key stops working once the clock passes its expiry", () => {
    const row = keyRow({ expiresAt: new Date(Date.now() + 2 * HOUR_MS) })
    expect(integrationKeyIsUsable(row)).toBe(true)
    clock.setOffset(2 * HOUR_MS + MINUTE_MS)
    expect(integrationKeyIsUsable(row)).toBe(false)
  })

  it("the previous token stops working once the rotation overlap ends", () => {
    const row = keyRow({
      previousTokenHash: "previous-hash",
      previousTokenExpiresAt: new Date(Date.now() + 10 * MINUTE_MS),
    })
    expect(integrationKeyTokenIsUsable(row, "previous-hash")).toBe(true)
    clock.setOffset(11 * MINUTE_MS)
    expect(integrationKeyTokenIsUsable(row, "previous-hash")).toBe(false)
    expect(integrationKeyTokenIsUsable(row, "current-hash")).toBe(true)
  })

  it("a rotation receipt becomes purgeable once the clock passes its expiry", () => {
    const row = keyRow({
      rotationReceiptTokenEnc: "sealed",
      rotationReceiptExpiresAt: new Date(Date.now() + 5 * MINUTE_MS),
    })
    expect(rotationReceiptIsPurgeable(row)).toBe(false)
    clock.setOffset(6 * MINUTE_MS)
    expect(rotationReceiptIsPurgeable(row)).toBe(true)
  })
})
