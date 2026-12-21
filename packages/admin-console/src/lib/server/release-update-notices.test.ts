import { describe, expect, it } from "bun:test"
import type { ReleaseCatalog } from "@vindcom/platform-core/version/release-catalog"
import { releaseUpdateNotices } from "./release-update-notices"

const catalog: ReleaseCatalog = {
  schemaVersion: 1,
  edition: "community",
  channel: "stable",
  revision: 4,
  issuedAt: 1,
  expiresAt: 999999,
  artifacts: [
    { artifactId: "console", component: "admin-console", target: "oci", version: "2.1.0", digest: "sha256:" + "a".repeat(64) },
    { artifactId: "gateway", component: "gateway", target: "oci", version: "2.0.1", digest: "sha256:" + "b".repeat(64) },
    { artifactId: "web-ui", component: "web-ui", target: "oci", version: "2.2.0", digest: "sha256:" + "c".repeat(64) },
    { artifactId: "vscode", component: "vscode", target: "vsix", version: "2.0.0", digest: "sha256:" + "d".repeat(64) },
  ],
}

describe("Component update notices", () => {
  it("compares each installed version independently and represents an unknown version honestly", () => {
    const updates = releaseUpdateNotices(catalog, {
      admin_console: "2.1.0",
      gateway: undefined,
      web_ui: "2.0.0",
    }, [])
    expect(updates).toEqual([
      { component: "gateway", currentVersion: null, latestVersion: "2.0.1", releaseUrl: "" },
      { component: "web_ui", currentVersion: "2.0.0", latestVersion: "2.2.0", releaseUrl: "" },
    ])
  })

  it("compares numeric SemVer versions and dismisses a single component at its specific version", () => {
    const updates = releaseUpdateNotices(catalog, {
      admin_console: "2.0.10",
      gateway: "2.0.0",
      web_ui: "2.10.0",
    }, [{ component: "gateway", version: "2.0.1" }])
    expect(updates.map(({ component }) => component)).toEqual(["admin_console"])
  })
})
