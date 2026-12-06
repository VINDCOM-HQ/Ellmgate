import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: DeploymentIdentityCard } = await import("./DeploymentIdentityCard.svelte")

const IDENTITY: EnrollmentToken.DeploymentIdentity = {
  deploymentId: "8c1f0b9e-2d4a-4b6c-9e1f-0a2b3c4d5e6f",
  consoleUrl: "https://console.example.com",
  signingKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "B".repeat(43) },
  pinnedKey: `k1_AAAAAAAAAAAAAAAA:${"B".repeat(43)}`,
  deploymentFingerprint: "56e14d7e3cb7b2c63d511acf38704003",
}

function body(identity: EnrollmentToken.DeploymentIdentity | null): string {
  return render(DeploymentIdentityCard, { props: { identity, loading: false } }).body
}

describe("DeploymentIdentityCard", () => {
  it("shows the fingerprint first, grouped in fours as the clients show it", () => {
    const html = body(IDENTITY)
    expect(html).toContain("56e1 4d7e 3cb7 b2c6 3d51 1acf 3870 4003")
    expect(html).not.toContain(IDENTITY.deploymentFingerprint)
    const fingerprint = html.indexOf("Deployment fingerprint")
    expect(fingerprint).toBeGreaterThan(-1)
    expect(fingerprint).toBeLessThan(html.indexOf("Deployment ID"))
    expect(html.indexOf("Deployment ID")).toBeLessThan(html.indexOf("Configuration-signing key"))
  })

  it("names the MDM machine policy values for the deployment ID and signing key", () => {
    const html = body(IDENTITY)
    expect(html).toContain("ExpectedDeploymentId")
    expect(html).toContain("PinnedKeys")
    expect(html).toContain(IDENTITY.deploymentId)
    expect(html).toContain(IDENTITY.pinnedKey)
  })

  it("reports a missing identity", () => {
    expect(body(null)).toContain("could not be loaded")
  })
})
