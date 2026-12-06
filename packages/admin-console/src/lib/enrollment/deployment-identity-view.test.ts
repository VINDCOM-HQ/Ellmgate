import { describe, expect, it } from "bun:test"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { deploymentIdentityRows } from "./deployment-identity-view"

const IDENTITY: EnrollmentToken.DeploymentIdentity = {
  deploymentId: "8c1f0b9e-2d4a-4b6c-9e1f-0a2b3c4d5e6f",
  consoleUrl: null,
  signingKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "B".repeat(43) },
  pinnedKey: `k1_AAAAAAAAAAAAAAAA:${"B".repeat(43)}`,
  deploymentFingerprint: "56e14d7e3cb7b2c63d511acf38704003",
}

describe("deploymentIdentityRows", () => {
  it("puts the fingerprint first, displays it grouped and copies the raw value", () => {
    const [first] = deploymentIdentityRows(IDENTITY)
    expect(first).toMatchObject({
      field: "deploymentFingerprint",
      value: "56e14d7e3cb7b2c63d511acf38704003",
      display: "56e1 4d7e 3cb7 b2c6 3d51 1acf 3870 4003",
    })
  })

  it("orders the MDM policy values after it and shows them unchanged", () => {
    const rows = deploymentIdentityRows(IDENTITY)
    expect(rows.map((row) => row.field)).toEqual(["deploymentFingerprint", "deploymentId", "pinnedKey"])
    expect(rows.slice(1).every((row) => row.display === row.value)).toBe(true)
    expect(rows[1]?.hint).toContain("ExpectedDeploymentId")
    expect(rows[2]?.hint).toContain("PinnedKeys")
    expect(rows[2]?.hint).toContain("kid:publicKey")
  })
})
