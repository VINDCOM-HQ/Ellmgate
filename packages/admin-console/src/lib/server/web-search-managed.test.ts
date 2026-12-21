import { describe, expect, test } from "bun:test"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import {
  agentWebSearchFromRows,
  managedWebSearchFromRows,
  resolveManagedWebSearchPacks,
  toManagedWebSearchPolicy,
  type WebSearchPolicyRowFields,
} from "./web-search-managed"

function row(overrides: Partial<WebSearchPolicyRowFields> = {}): WebSearchPolicyRowFields {
  return {
    mode: "blocklist",
    blockedDomains: [],
    blockedCategories: [],
    allowedDomains: [],
    enabled: true,
    enforcement: "enforce",
    recordSearchTerms: false,
    allowLocalServices: true,
    ...overrides,
  }
}

describe("agent webSearch mapping shared by bootstrap and config", () => {
  test("emits nothing when the tenant has no web search row", () => {
    expect(managedWebSearchFromRows([])).toBeUndefined()
  })

  test("carries no search index choice, which the deployment operator owns", () => {
    const managed = managedWebSearchFromRows([row()])
    expect(managed).not.toHaveProperty("searchBackend")
    expect(managed).not.toHaveProperty("searxngUrl")
  })

  test("carries categories by id and keeps blockedDomains to the custom list", () => {
    const managed = toManagedWebSearchPolicy(
      row({ blockedCategories: ["gambling", "piracy", "torrents"], blockedDomains: ["WWW.Example.com"] }),
    )
    expect(managed.blockedDomains).toEqual(["www.example.com"])
    expect(managed.blockedCategories).toEqual(["gambling", "piracy"])
    expect(managed.categoryPack).toBeNull()
    expect(managed.threatFeedPack).toBeNull()
  })

  test("carries the category pack reference it is given", () => {
    const categoryPack = { version: "2026.09.28-1", sha256: "d".repeat(64) }
    const managed = managedWebSearchFromRows([row({ blockedCategories: ["adult"] })], {
      categoryPack,
      threatFeedPack: null,
    })
    expect(managed?.categoryPack).toEqual(categoryPack)
    expect(agentWebSearchFromRows([row()], { categoryPack, threatFeedPack: null })?.categoryPack).toEqual(categoryPack)
  })

  test("resolves the bundled category pack reference from the committed manifest", async () => {
    const packs = await resolveManagedWebSearchPacks("11110000-0000-4000-8000-000000000001", false)
    const manifest = JSON.parse(
      await Bun.file(new URL("../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
    )
    expect(packs).toEqual({
      categoryPack: { version: manifest.version, sha256: manifest.sha256 },
      threatFeedPack: null,
    })
  })

  test("normalises allowed domains and keeps mode and enabled", () => {
    const managed = toManagedWebSearchPolicy(
      row({ mode: "allowlist", allowedDomains: ["*.Docs.rs", "www.github.com"], enabled: false }),
    )
    expect(managed).toMatchObject({
      mode: "allowlist",
      allowedDomains: ["*.docs.rs", "www.github.com"],
      enabled: false,
    })
  })

  test("matches the shared schema's toManaged for a well-formed row", () => {
    const fields = row({
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: ["adult"],
      allowedDomains: ["docs.rs"],
    })
    const expected = WebSearchPolicy.toManaged({
      id: "b0000000-0000-1000-8000-000000000001",
      tenantId: "a0000000-0000-1000-8000-000000000001",
      mode: "blocklist",
      blockedDomains: ["example.com"],
      blockedCategories: ["adult"],
      allowedDomains: ["docs.rs"],
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    })
    expect(toManagedWebSearchPolicy(fields)).toEqual(expected)
  })
})

describe("bootstrap and config endpoints", () => {
  test("give engines the policy without any search index location", () => {
    const agentPolicy = agentWebSearchFromRows([row({ enforcement: "observe" })])
    expect(agentPolicy).not.toHaveProperty("searchBackend")
    expect(agentPolicy).not.toHaveProperty("searxngUrl")
    expect(agentPolicy?.enforcement).toBe("observe")
    expect(agentWebSearchFromRows([])).toBeUndefined()
  })

  test("both build webSearch through the one shared managed config builder", async () => {
    const [bootstrap, config, builder] = await Promise.all(
      [
        "../../routes/api/v1/device/bootstrap/+server.ts",
        "../../routes/api/v1/device/config/+server.ts",
        "./agent-config/managed-config-builder.ts",
      ].map((path) => Bun.file(new URL(path, import.meta.url)).text()),
    )
    for (const route of [bootstrap, config]) {
      expect(route).toContain('from "#lib/server/agent-config/managed-config-builder.ts"')
      expect(route).not.toContain("agentWebSearchFromRows")
    }
    expect(builder).toContain("webSearch: agentWebSearchFromRows(sources.webSearch, webPacks)")
    expect(builder).toMatch(
      /resolveManagedWebSearchPacks\(\s*tenantId,\s*hasLicenseFeature\(licenseCtx, "webThreatFeeds"\),?\s*\)/,
    )
    expect(builder).not.toContain("WebSearchPolicy.toManaged")
  })

  test("the ETag is derived from the same packs the body returns", async () => {
    const builder = await Bun.file(new URL("./agent-config/managed-config-builder.ts", import.meta.url)).text()
    expect(builder).toMatch(
      /computeConfigETag\(\s*tenantId,\s*extras\.webPacks,\s*agentsMdSubjectDigest\(agentsMd\),\s*extras\.enterprise\.etagParts,\s*callerEtagPart\(auditRecording\.etagPart,\s*elevatedExecutionPart,\s*audiencePart\),?\s*\)/,
    )
  })

  test("passes observe mode and search term recording through from the row", () => {
    const managed = toManagedWebSearchPolicy(row({ enforcement: "observe", recordSearchTerms: true }))
    expect(managed.enforcement).toBe("observe")
    expect(managed.recordSearchTerms).toBe(true)
  })

  test("defaults to enforce without search terms when the row predates the columns", () => {
    const managed = toManagedWebSearchPolicy(row({ enforcement: null, recordSearchTerms: null }))
    expect(managed.enforcement).toBe("enforce")
    expect(managed.recordSearchTerms).toBe(false)
  })

  test("treats an unknown enforcement value as enforce so nothing fails open", () => {
    expect(toManagedWebSearchPolicy(row({ enforcement: "off" })).enforcement).toBe("enforce")
  })

  test("gives engines the local services setting, defaulting to allowed when the row predates the column", () => {
    expect(agentWebSearchFromRows([row({ allowLocalServices: false })])?.allowLocalServices).toBe(false)
    expect(agentWebSearchFromRows([row({ allowLocalServices: true })])?.allowLocalServices).toBe(true)
    expect(agentWebSearchFromRows([row({ allowLocalServices: null })])?.allowLocalServices).toBe(true)
  })
})
