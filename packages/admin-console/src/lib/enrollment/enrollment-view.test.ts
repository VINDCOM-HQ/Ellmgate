import { describe, expect, it } from "bun:test"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import {
  activationBadge,
  attestationLabel,
  canRevoke,
  cloneBadge,
  canRevokeUserKey,
  deleteRefusalText,
  shortThumbprint,
  tokenAction,
  tokenBadge,
  tokenStatus,
  usageLabel,
  userKeyAttestation,
  userKeyStatusBadge,
  userKeyTierChip,
  userKeyUsage,
  visibleTokens,
} from "./enrollment-view"

const NOW = new Date("2027-01-15T08:00:00.000Z")

function token(overrides: Partial<EnrollmentToken.Info> = {}): EnrollmentToken.Info {
  return {
    id: "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90",
    tenantId: "11111111-1111-4111-8111-111111111111",
    tokenClass: "bulk",
    label: "MDM",
    maxActivations: 10,
    activationCount: 2,
    deviceCount: 2,
    hourlyCap: 5,
    expiresAt: "2027-01-16T08:00:00.000Z",
    revoked: false,
    makRequirement: "optional",
    usageAlertedAt: null,
    createdBy: "11111111-1111-4111-8111-111111111111",
    createdByEmail: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  }
}

function activation(overrides: Partial<EnrollmentToken.Activation> = {}): EnrollmentToken.Activation {
  return {
    id: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    tokenId: "3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90",
    tokenLabel: "MDM",
    status: "active",
    deviceKeyThumbprint: "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
    reportedHostname: "build-agent-07",
    reportedPlatform: "linux",
    reportedArch: "x64",
    reportedAgentVersion: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    lastHeartbeatAt: null,
    revokedAt: null,
    unenrolledAt: null,
    makProtection: null,
    makRegisteredAt: null,
    scope: null,
    userKeyCount: 0,
    userKeyCap: 25,
    userKeyCapOverride: null,
    possibleClone: false,
    ...overrides,
  }
}

describe("enrolment view helpers", () => {
  it("derives token status in the same order as the server", () => {
    expect(tokenStatus(token(), NOW)).toBe("active")
    expect(tokenStatus(token({ revoked: true }), NOW)).toBe("revoked")
    expect(tokenStatus(token({ expiresAt: "2027-01-15T07:59:59.000Z" }), NOW)).toBe("expired")
    expect(tokenStatus(token({ activationCount: 10 }), NOW)).toBe("exhausted")
  })

  it("uses semantic badge colours, amber for the usage alert", () => {
    expect(tokenBadge(token(), NOW).className).toBe("badge badge-green")
    expect(tokenBadge(token({ usageAlertedAt: "2027-01-10T00:00:00.000Z" }), NOW)).toEqual({
      label: "80% used",
      className: "badge badge-amber",
    })
    expect(tokenBadge(token({ revoked: true }), NOW).className).toBe("badge badge-red")
    expect(activationBadge(activation({ status: "unenrolled" })).className).toBe("badge badge-gray")
  })

  it("shows a short thumbprint", () => {
    expect(shortThumbprint("AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc")).toBe("AkXIZFzo…hdtc")
  })

  it("only offers revoke for enrolled devices", () => {
    expect(canRevoke(activation())).toBe(true)
    expect(canRevoke(activation({ status: "revoked" }))).toBe(false)
  })

  it("describes usage with the hourly cap", () => {
    expect(usageLabel(token())).toBe("2 / 10, 5/hour")
    expect(usageLabel(token({ tokenClass: "link", maxActivations: 1, activationCount: 0, hourlyCap: null }))).toBe(
      "0 / 1",
    )
  })
})

function userKey(overrides: Partial<EnrollmentUserKeyAdmin.UserKeyView> = {}): EnrollmentUserKeyAdmin.UserKeyView {
  return {
    id: "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    activationId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
    userId: "a1111111-1111-4111-8111-111111111111",
    userEmail: "sam@example.test",
    userDisplayName: "Sam",
    binding: "machine_attested",
    status: "active",
    statusReason: null,
    keyThumbprint: "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
    attestedAt: "2027-01-15T05:00:00.000Z",
    lastSeenAt: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    closedAt: null,
    platform: "windows",
    agentVersion: null,
    ...overrides,
  }
}

describe("machine attestation and user keys", () => {
  it("labels MAK protection as reported", () => {
    expect(attestationLabel(activation({ makProtection: "tpm" }))).toBe("TPM (reported)")
    expect(attestationLabel(activation({ makProtection: "software" }))).toBe("Software (reported)")
    expect(attestationLabel(activation())).toBe("None")
  })

  it("shows user-key usage against the cap and flags a full machine", () => {
    expect(userKeyUsage(activation({ userKeyCount: 3, userKeyCap: 25 }))).toEqual({ label: "3 of 25", atCap: false })
    expect(userKeyUsage(activation({ userKeyCount: 25, userKeyCap: 25 }))).toEqual({ label: "25 of 25", atCap: true })
  })

  it("explains that asserted keys are not proof of an enrolled device", () => {
    expect(userKeyTierChip(userKey())).toMatchObject({ label: "Machine-attested" })
    const asserted = userKeyTierChip(userKey({ binding: "asserted", attestedAt: null }))
    expect(asserted.label).toBe("Asserted")
    expect(asserted.title).toBe("Asserted keys are not proof of an enrolled device")
  })

  it("reports attestation freshness against the tenant window", () => {
    expect(userKeyAttestation(userKey(), 24, NOW)).toEqual({ label: "3 h ago", stale: false })
    expect(userKeyAttestation(userKey({ attestedAt: "2027-01-14T06:00:00.000Z" }), 24, NOW)).toEqual({
      label: "26 h ago (stale)",
      stale: true,
    })
    expect(userKeyAttestation(userKey({ binding: "asserted", attestedAt: null }), 24, NOW)).toEqual({
      label: "Not attested",
      stale: false,
    })
  })

  it("only active keys can be revoked and closed keys show why", () => {
    expect(canRevokeUserKey(userKey())).toBe(true)
    expect(canRevokeUserKey(userKey({ status: "revoked", statusReason: "admin" }))).toBe(false)
    expect(userKeyStatusBadge(userKey({ status: "revoked", statusReason: "machine_revoked" }))).toEqual({
      label: "Revoked (machine revoked)",
      className: "badge badge-red",
    })
    expect(userKeyStatusBadge(userKey())).toEqual({ label: "Active", className: "badge badge-green" })
  })
})

describe("cloneBadge", () => {
  it("flags an activation that looks cloned and says it is only a suspicion", () => {
    expect(cloneBadge(activation({ possibleClone: true }))).toEqual({
      label: "Possible clone",
      className: "badge badge-amber",
      title:
        "Agents on two or more hostnames used this enrolment in the last 24 hours. Check whether the machine was imaged after enrolment; nothing was revoked.",
    })
    expect(cloneBadge(activation({ possibleClone: false }))).toBeNull()
  })
})

describe("token actions", () => {
  it("offers revoke on an active token, whatever its devices", () => {
    expect(tokenAction(token(), NOW)).toBe("revoke")
    expect(tokenAction(token({ deviceCount: 0 }), NOW)).toBe("revoke")
  })

  it("offers delete only on an inactive token that enrolled no device", () => {
    expect(tokenAction(token({ revoked: true, deviceCount: 0 }), NOW)).toBe("delete")
    expect(tokenAction(token({ expiresAt: "2027-01-14T08:00:00.000Z", deviceCount: 0 }), NOW)).toBe("delete")
    expect(tokenAction(token({ activationCount: 10, deviceCount: 0 }), NOW)).toBe("delete")
  })

  it("offers nothing on an inactive token that enrolled devices", () => {
    expect(tokenAction(token({ revoked: true, deviceCount: 1 }), NOW)).toBe("none")
    expect(tokenAction(token({ expiresAt: null, deviceCount: 3 }), NOW)).toBe("none")
  })

  it("names its own text for each delete refusal code and nothing for others", () => {
    expect(deleteRefusalText("enrollment_token_active")).toBe("Revoke this token before deleting it.")
    expect(deleteRefusalText("enrollment_token_has_devices")).toContain("enrolled devices")
    expect(deleteRefusalText("conflict")).toBeNull()
    expect(deleteRefusalText(undefined)).toBeNull()
  })
})

describe("visibleTokens", () => {
  const active = token({ id: "11111111-1111-4111-8111-000000000001" })
  const revoked = token({ id: "11111111-1111-4111-8111-000000000002", revoked: true })
  const expired = token({ id: "11111111-1111-4111-8111-000000000003", expiresAt: "2027-01-01T00:00:00.000Z" })
  const all = [active, revoked, expired]

  it("lists only active tokens by default and counts the hidden ones", () => {
    expect(visibleTokens(all, false, NOW)).toEqual({ tokens: [active], hiddenCount: 2 })
  })

  it("lists every token when inactive tokens are shown", () => {
    expect(visibleTokens(all, true, NOW)).toEqual({ tokens: all, hiddenCount: 0 })
  })

  it("hides nothing when every token is active", () => {
    expect(visibleTokens([active], false, NOW)).toEqual({ tokens: [active], hiddenCount: 0 })
  })
})
