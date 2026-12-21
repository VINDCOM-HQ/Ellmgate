import { describe, expect, it } from "bun:test"
import { consolePageAllowed } from "./console-page-access"
import {
  canCancelTenantKeyRotation,
  canRotateTenantKey,
  canStartTenantKeyRotation,
  TenantKeyRotation,
  TenantKeyStatus,
  tenantKeyRotationNotice,
  tenantKeyRotationProgress,
  tenantKeyRotationRunning,
  tenantKeyRotationSummary,
} from "./tenant-key-status"

const status: TenantKeyStatus = {
  keyProvider: "builtin",
  initialised: true,
  provider: "builtin",
  createdAt: "2026-01-01T00:00:00.000Z",
  rotatedAt: null,
  cryptoPeriodDays: 365,
  ageDays: 331,
  overdue: false,
  dueInDays: 34,
  activeVersion: 1,
  rotation: null,
}

const running: TenantKeyRotation = {
  id: "d1000000-0000-4000-8000-000000000001",
  status: "running",
  phase: "resealing",
  fromVersion: 1,
  toVersion: 2,
  resealed: 12,
  remaining: 8,
  unreadable: 0,
  blockedReason: null,
  families: [
    { family: "llm_config.provider_config", resealed: 10, remaining: 8, unreadable: 0 },
    { family: "mail_settings.password", resealed: 2, remaining: 0, unreadable: 0 },
  ],
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:05.000Z",
  completedAt: null,
  cancelledAt: null,
}

describe("tenant key card", () => {
  it("shows the key status in Settings to manage_platform or view_configuration only", () => {
    expect(consolePageAllowed("/settings", { manage_platform: true })).toBe(true)
    expect(consolePageAllowed("/settings", { view_configuration: true })).toBe(true)
    expect(consolePageAllowed("/settings", { manage_security: true, manage_devices: true })).toBe(false)
    expect(TenantKeyStatus.safeParse(status).success).toBe(true)
    expect(TenantKeyStatus.safeParse({ ...status, overdue: "no" }).success).toBe(false)
  })

  it("reports when the key is due for rotation and when it is overdue", () => {
    expect(tenantKeyRotationNotice(status)).toEqual({
      kind: "due",
      text: "Crypto period 365 days. Due for rotation in 34 days.",
    })
    expect(tenantKeyRotationNotice({ ...status, dueInDays: 1 })?.text).toBe(
      "Crypto period 365 days. Due for rotation in 1 day.",
    )
    expect(tenantKeyRotationNotice({ ...status, ageDays: 400, overdue: true, dueInDays: null })).toEqual({
      kind: "overdue",
      text: "Overdue for rotation. This key is 400 days old, past its 365-day crypto period. Rotate it below. Overdue keys are recorded in the Audit Trail.",
    })
    expect(tenantKeyRotationNotice({ ...status, dueInDays: null })).toBeNull()
  })

  it("offers rotation only to manage_platform, not to a configuration viewer", () => {
    expect(canRotateTenantKey({ manage_platform: true })).toBe(true)
    expect(canRotateTenantKey({ view_configuration: true })).toBe(false)
    expect(canRotateTenantKey({ manage_security: true })).toBe(false)
    expect(canRotateTenantKey(undefined)).toBe(false)
  })
})

describe("tenant data key rotation progress", () => {
  it("accepts the rotation progress the status API sends and refuses a malformed one", () => {
    expect(TenantKeyStatus.safeParse({ ...status, activeVersion: 2, rotation: running }).success).toBe(true)
    expect(TenantKeyRotation.safeParse({ ...running, phase: "paused" }).success).toBe(false)
  })

  it("reports a running rotation and refuses to offer a second one until it finishes", () => {
    const withRotation = { ...status, activeVersion: 2, rotation: running }
    expect(tenantKeyRotationRunning(withRotation)).toBe(true)
    expect(canStartTenantKeyRotation({ manage_platform: true }, withRotation)).toBe(false)
    const done = {
      ...withRotation,
      rotation: { ...running, status: "completed" as const, phase: "completed" as const },
    }
    expect(tenantKeyRotationRunning(done)).toBe(false)
    expect(canStartTenantKeyRotation({ manage_platform: true }, done)).toBe(true)
    expect(canStartTenantKeyRotation({ view_configuration: true }, done)).toBe(false)
    expect(canStartTenantKeyRotation({ manage_platform: true }, { ...status, initialised: false })).toBe(false)
  })

  it("counts re-sealed values against everything still to move", () => {
    expect(tenantKeyRotationProgress(running)).toEqual({ done: 12, total: 20, percent: 60 })
    expect(tenantKeyRotationProgress({ ...running, resealed: 0, remaining: 0 })).toEqual({
      done: 0,
      total: 0,
      percent: 100,
    })
  })

  it("explains each phase in plain words", () => {
    expect(tenantKeyRotationSummary(running)).toBe("Moving stored secrets to key version 2: 12 of 20 done.")
    expect(tenantKeyRotationSummary({ ...running, phase: "retiring", remaining: 0 })).toBe(
      "Every stored secret now uses key version 2. Key version 1 is retired after a short safety wait.",
    )
    expect(
      tenantKeyRotationSummary({
        ...running,
        phase: "blocked",
        blockedReason: "tenant_secret_unreadable",
        unreadable: 1,
        families: [{ family: "llm_config.provider_config", resealed: 3, remaining: 1, unreadable: 1 }],
      }),
    ).toBe(
      "1 stored value cannot be opened with any key, so key version 1 is kept. Re-enter it to finish: Model provider settings.",
    )
    expect(
      tenantKeyRotationSummary({ ...running, phase: "blocked", blockedReason: "unregistered_sealed_column" }),
    ).toBe(
      "Values sealed with key version 1 were found in a column the rotation does not cover, so key version 1 is kept. Contact support.",
    )
    expect(
      tenantKeyRotationSummary({ ...running, phase: "blocked", blockedReason: "enterprise_families_unavailable" }),
    ).toBe(
      "The Enterprise module that lists its sealed fields could not load, so key version 1 is kept. It retries automatically.",
    )
    expect(
      tenantKeyRotationSummary({
        ...running,
        status: "completed",
        phase: "completed",
        remaining: 0,
        completedAt: "2026-11-28T00:02:00.000Z",
      }),
    ).toBe("Completed. Key version 2 is active and key version 1 is retired.")
  })
})

describe("cancelling a blocked rotation", () => {
  const blocked: TenantKeyRotation = {
    ...running,
    phase: "blocked",
    blockedReason: "tenant_secret_unreadable",
    unreadable: 1,
    families: [{ family: "llm_config.provider_config", resealed: 3, remaining: 1, unreadable: 1 }],
  }

  it("is offered only to manage_platform and only while a value that cannot be opened blocks the rotation", () => {
    const withBlocked = { ...status, activeVersion: 2, rotation: blocked }
    expect(canCancelTenantKeyRotation({ manage_platform: true }, withBlocked)).toBe(true)
    expect(canCancelTenantKeyRotation({ view_configuration: true }, withBlocked)).toBe(false)
    expect(canCancelTenantKeyRotation({ manage_platform: true }, { ...withBlocked, rotation: running })).toBe(false)
    expect(
      canCancelTenantKeyRotation(
        { manage_platform: true },
        { ...withBlocked, rotation: { ...blocked, blockedReason: "unregistered_sealed_column" } },
      ),
    ).toBe(false)
    expect(canCancelTenantKeyRotation({ manage_platform: true }, status)).toBe(false)
  })

  it("accepts a cancelled rotation from the status API and explains that the old key stayed active", () => {
    const cancelled: TenantKeyRotation = {
      ...blocked,
      status: "cancelled",
      phase: "cancelled",
      cancelledAt: "2026-11-28T00:05:00.000Z",
    }
    expect(TenantKeyStatus.safeParse({ ...status, rotation: cancelled }).success).toBe(true)
    expect(tenantKeyRotationRunning({ ...status, rotation: cancelled })).toBe(false)
    expect(canStartTenantKeyRotation({ manage_platform: true }, { ...status, rotation: cancelled })).toBe(true)
    expect(tenantKeyRotationSummary(cancelled)).toBe(
      "Cancelled. Key version 1 stays active. Values already moved to key version 2 stay readable, and the next rotation moves them on.",
    )
  })
})
