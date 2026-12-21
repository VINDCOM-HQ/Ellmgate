import { describe, expect, it } from "bun:test"
import { allowsLegacyCommunityReleaseDiscovery, parsePublicReleaseVersions } from "./release-catalog-service"

const versions = {
  "admin-console": "1.1.0", gateway: "2.2.0", "web-ui": "3.3.0",
  vscode: "4.4.0", desktop: "5.5.0", tui: null,
}

describe("release discovery boundaries", () => {
  it("accepts only a bounded, versions-only stable response", async () => {
    expect(await parsePublicReleaseVersions(Response.json(versions))).toEqual(versions)
    const invalid = [
      Response.json({ ...versions, link: "https://example.test/artefact" }),
      Response.json({ ...versions, desktop: "5.5.0-beta.1" }),
      Response.json({ ...versions, desktop: "x".repeat(5000) }),
      Response.json(versions, { status: 503 }),
      new Response(JSON.stringify(versions)),
    ]
    for (const response of invalid) expect(await parsePublicReleaseVersions(response)).toBeNull()
  })

  it("never uses the Community legacy feed when signed discovery is configured or Enterprise is present", async () => {
    expect(await allowsLegacyCommunityReleaseDiscovery(async () => null, "")).toBe(true)
    expect(await allowsLegacyCommunityReleaseDiscovery(async () => null, "configured")).toBe(false)
    expect(await allowsLegacyCommunityReleaseDiscovery(async () => ({ publicKeys: () => undefined, fetch: async () => null }), "")).toBe(false)
    expect(await allowsLegacyCommunityReleaseDiscovery(async () => { throw new Error("adapter unavailable") }, "")).toBe(false)
  })
})
