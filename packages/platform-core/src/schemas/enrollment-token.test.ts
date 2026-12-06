import { describe, expect, test } from "bun:test"
import { EnrollmentToken } from "./enrollment-token"

const ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

describe("EnrollmentToken.Create", () => {
  test("a link token needs only a label", () => {
    expect(EnrollmentToken.Create.parse({ tokenClass: "link", label: " Laptop for Sam " })).toEqual({
      tokenClass: "link",
      label: "Laptop for Sam",
    })
  })

  test("a link token cannot carry its own limits", () => {
    expect(EnrollmentToken.Create.safeParse({ tokenClass: "link", label: "x", maxActivations: 5 }).success).toBe(false)
  })

  test("a bulk token requires an expiry of at most 90 days, an hourly cap and an activation limit", () => {
    const bulk = { tokenClass: "bulk", label: "MDM", maxActivations: 500, expiresInHours: 2160, hourlyCap: 100 }
    expect(EnrollmentToken.Create.safeParse(bulk).success).toBe(true)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, expiresInHours: 2161 }).success).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, expiresInHours: 0 }).success).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, expiresInHours: null }).success).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, maxActivations: 0 }).success).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, hourlyCap: 0 }).success).toBe(false)
    const { hourlyCap: _cap, ...withoutCap } = bulk
    expect(EnrollmentToken.Create.safeParse(withoutCap).success).toBe(false)
  })

  test("unknown token classes cannot be created", () => {
    expect(EnrollmentToken.Create.safeParse({ tokenClass: "unlimited", label: "x" }).success).toBe(false)
  })

  test("labels are bounded", () => {
    expect(EnrollmentToken.Create.safeParse({ tokenClass: "link", label: "   " }).success).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ tokenClass: "link", label: "a".repeat(256) }).success).toBe(false)
  })
})

describe("EnrollmentToken.RevokeSelection", () => {
  test("selected revocation takes unique ids up to the bulk limit", () => {
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "selected", activationIds: [ID] }).success).toBe(true)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "selected", activationIds: [] }).success).toBe(false)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "selected", activationIds: [ID, ID] }).success).toBe(
      false,
    )
    const tooMany = Array.from({ length: 501 }, (_, i) => `6f1c2d3e-4b5a-4c6d-9e7f-${String(i).padStart(12, "0")}`)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "selected", activationIds: tooMany }).success).toBe(false)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "selected", activationIds: ["../x"] }).success).toBe(
      false,
    )
  })

  test("revoke all accepts an optional password for owner step-up", () => {
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "all" }).success).toBe(true)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "all", password: "p" }).success).toBe(true)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "all", password: "" }).success).toBe(false)
    expect(EnrollmentToken.RevokeSelection.safeParse({ scope: "everything" }).success).toBe(false)
  })
})

describe("EnrollmentToken MAK requirement", () => {
  test("a bulk token may require a machine attestation key; link tokens cannot", () => {
    const bulk = { tokenClass: "bulk", label: "MDM", maxActivations: 5, expiresInHours: 24, hourlyCap: 5 }
    expect(EnrollmentToken.Create.parse(bulk)).not.toHaveProperty("makRequirement")
    expect(EnrollmentToken.Create.parse({ ...bulk, makRequirement: "required" })).toMatchObject({
      makRequirement: "required",
    })
    expect(
      EnrollmentToken.Create.safeParse({ tokenClass: "link", label: "x", makRequirement: "required" }).success,
    ).toBe(false)
    expect(EnrollmentToken.Create.safeParse({ ...bulk, makRequirement: "always" }).success).toBe(false)
  })

  test("activations report MAK protection, scope and user-key counts", () => {
    const activation = {
      id: ID,
      tokenId: ID,
      tokenLabel: null,
      status: "active",
      deviceKeyThumbprint: "thumbprint",
      reportedHostname: null,
      reportedPlatform: null,
      reportedArch: null,
      reportedAgentVersion: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      lastHeartbeatAt: null,
      revokedAt: null,
      unenrolledAt: null,
      makProtection: "tpm",
      makRegisteredAt: "2026-10-18T00:00:00.000Z",
      scope: "machine",
      userKeyCount: 3,
      userKeyCap: 25,
      userKeyCapOverride: null,
      possibleClone: false,
    }
    expect(EnrollmentToken.Activation.safeParse(activation).success).toBe(true)
    expect(EnrollmentToken.Activation.safeParse({ ...activation, makProtection: "hsm" }).success).toBe(false)
  })

  test("activations always say whether they look cloned", () => {
    const { possibleClone: _flag, ...withoutFlag } = {
      id: ID,
      tokenId: ID,
      tokenLabel: null,
      status: "active",
      deviceKeyThumbprint: "thumbprint",
      reportedHostname: null,
      reportedPlatform: null,
      reportedArch: null,
      reportedAgentVersion: null,
      createdAt: "2026-10-18T00:00:00.000Z",
      lastHeartbeatAt: null,
      revokedAt: null,
      unenrolledAt: null,
      makProtection: null,
      makRegisteredAt: null,
      scope: null,
      userKeyCount: 0,
      userKeyCap: 25,
      userKeyCapOverride: null,
      possibleClone: true,
    }
    expect(EnrollmentToken.Activation.safeParse({ ...withoutFlag, possibleClone: true }).success).toBe(true)
    expect(EnrollmentToken.Activation.safeParse(withoutFlag).success).toBe(false)
    expect(EnrollmentToken.Activation.safeParse({ ...withoutFlag, possibleClone: "yes" }).success).toBe(false)
  })
})

describe("EnrollmentToken.ActivationQuery", () => {
  test("accepts an attestation state filter and an opaque cursor", () => {
    expect(
      EnrollmentToken.ActivationQuery.parse({ attestation: "attestable", cursor: "eyJ2IjoxfQ", limit: "500" }),
    ).toEqual({ attestation: "attestable", cursor: "eyJ2IjoxfQ", limit: 500 })
    for (const state of EnrollmentToken.ATTESTATION_STATES) {
      expect(EnrollmentToken.ActivationQuery.safeParse({ attestation: state }).success).toBe(true)
    }
  })

  test("refuses unknown states, oversized pages and cursors outside base64url", () => {
    expect(EnrollmentToken.ActivationQuery.safeParse({ attestation: "tpm" }).success).toBe(false)
    expect(EnrollmentToken.ActivationQuery.safeParse({ limit: "501" }).success).toBe(false)
    expect(EnrollmentToken.ActivationQuery.safeParse({ cursor: "a/b" }).success).toBe(false)
    expect(EnrollmentToken.ActivationQuery.safeParse({ cursor: "" }).success).toBe(false)
    expect(EnrollmentToken.ActivationQuery.safeParse({ cursor: "a".repeat(513) }).success).toBe(false)
    expect(EnrollmentToken.ActivationQuery.safeParse({ tenantId: "x" }).success).toBe(false)
  })

  test("names every adoption state once", () => {
    expect([...EnrollmentToken.ATTESTATION_STATES]).toEqual([
      "attested_tpm",
      "attested_software",
      "attestable",
      "non_windows",
      "user_enrolled",
    ])
  })
})
