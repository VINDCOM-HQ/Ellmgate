import { afterAll, describe, expect, it, mock } from "bun:test"
import type { ReleaseCatalog } from "@vindcom/platform-core/version/release-catalog"

const state = {
  catalog: null as ReleaseCatalog | null,
  reads: [] as string[],
  enterpriseReads: 0,
  published: null as import("@vindcom/platform-core/version/release-catalog").ReleaseVersions | null,
}

mock.module("#lib/server/release-catalog-service.ts", () => ({
  readPublicReleaseVersions: () => state.published,
  readDeploymentReleaseCatalog: async (tenantId: string) => {
    state.reads.push(tenantId)
    return state.catalog
  },
}))

mock.module("#lib/server/enterprise/loaders/release-catalog.ts", () => ({
  loadOptionalEnterpriseReleaseCatalog: async () => {
    state.enterpriseReads++
    return { downloadsUrl: () => "https://catalogue.example.test/downloads" }
  },
}))

const { load } = await import("./+page.server")
afterAll(() => mock.restore())

const tenantId = "tenant-example"
const platformAdmin = { console_access: true, manage_platform: true }
function event(flags: Record<string, boolean>, authenticated = true, passwordChangeRequired = false, enterprise = false) {
  return {
    parent: async () => ({
      authenticated, tenantId, permissionFlags: flags, passwordChangeRequired,
      licenseTier: enterprise ? "enterprise" : "community", licenseActivated: enterprise,
    }),
    setHeaders: mock(() => {}),
  } as unknown as Parameters<typeof load>[0]
}

const catalog = {
  schemaVersion: 1,
  edition: "community",
  channel: "stable",
  revision: 7,
  issuedAt: 1,
  expiresAt: 999,
  artifacts: [{
    artifactId: "vscode",
    component: "vscode",
    target: "vsix",
    version: "1.2.3",
    fileName: "ellmgate-1.2.3.vsix",
    digest: "sha256:" + "a".repeat(64),
  }],
} satisfies ReleaseCatalog

describe("managed release packages", () => {
  it("denies unauthenticated, non-admin and password-change sessions before reading release data", async () => {
    await expect(load(event({}, false))).rejects.toMatchObject({ status: 401 })
    await expect(load(event({ console_access: true }))).rejects.toMatchObject({ status: 403 })
    await expect(load(event({ manage_platform: true }))).rejects.toMatchObject({ status: 403 })
    await expect(load(event(platformAdmin, true, true))).rejects.toMatchObject({ status: 403 })
    expect(state.reads).toEqual([])
    expect(state.enterpriseReads).toBe(0)
  })

  it("returns Community packages only to an administrator and prevents shared caching", async () => {
    state.catalog = catalog
    const request = event(platformAdmin)
    const result = await load(request)
    expect(result?.packages).toHaveLength(1)
    expect(result?.portal).toBeNull()
    expect(state.reads.at(-1)).toBe(tenantId)
    expect(request.setHeaders).toHaveBeenCalledWith({ "Cache-Control": "private, no-store" })
  })

  it("sends Enterprise administrators only to the configured authenticated portal", async () => {
    state.catalog = { ...catalog, edition: "enterprise" }
    const result = await load(event(platformAdmin, true, false, true))
    expect(result?.packages).toEqual([])
    expect(result?.portal).toBe("https://catalogue.example.test/downloads")
    expect(state.enterpriseReads).toBe(1)
  })

  it("shows published version numbers when there is no authenticated package catalogue", async () => {
    state.catalog = null
    state.published = { "admin-console": "1.2.3", gateway: "2.3.4", "web-ui": "3.4.5", vscode: "2.3.5", desktop: "2.1.4", tui: "3.1.5" }
    const result = await load(event(platformAdmin, true, false, true))
    expect(result).toMatchObject({
      versions: state.published,
      portal: "https://catalogue.example.test/downloads",
      packages: [],
      catalogAvailable: false,
    })
    state.published = null
  })

  it("returns no link when the verified catalogue is unavailable", async () => {
    state.catalog = null
    expect(await load(event(platformAdmin))).toMatchObject({
      packages: [],
      portal: null,
      catalogAvailable: false,
      serverImages: [],
    })
  })
})
