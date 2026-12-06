import { describe, expect, it } from "bun:test"
import { WebSearchPolicy } from "./web-search-policy"

const baseInfo = {
  id: "11111111-1111-4111-8111-111111111111",
  tenantId: "22222222-2222-4222-8222-222222222222",
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
}

const baseManaged = {
  mode: "blocklist",
  blockedDomains: [],
  allowedDomains: [],
  blockedCategories: [],
  categoryPack: null,
  threatFeedPack: null,
  enabled: true,
  enforcement: "enforce",
  recordSearchTerms: false,
  allowLocalServices: true,
}

describe("WebSearchPolicy enforcement and search term recording", () => {
  it("defaults a stored policy to enforce without recording search terms", () => {
    const info = WebSearchPolicy.Info.parse(baseInfo)
    expect(info.enforcement).toBe("enforce")
    expect(info.recordSearchTerms).toBe(false)
  })

  it("accepts observe mode and search term recording on a stored policy", () => {
    const info = WebSearchPolicy.Info.parse({ ...baseInfo, enforcement: "observe", recordSearchTerms: true })
    expect(info.enforcement).toBe("observe")
    expect(info.recordSearchTerms).toBe(true)
  })

  it("rejects an unknown enforcement mode", () => {
    expect(WebSearchPolicy.Info.safeParse({ ...baseInfo, enforcement: "audit" }).success).toBe(false)
    expect(WebSearchPolicy.Update.safeParse({ enforcement: "off" }).success).toBe(false)
  })

  it("leaves both fields untouched in an update that does not name them", () => {
    const update = WebSearchPolicy.Update.parse({ mode: "allowlist" })
    expect(update.enforcement).toBeUndefined()
    expect(update.recordSearchTerms).toBeUndefined()
  })

  it("accepts both fields in an update", () => {
    const update = WebSearchPolicy.Update.parse({ enforcement: "observe", recordSearchTerms: true })
    expect(update).toEqual({ enforcement: "observe", recordSearchTerms: true })
  })

  it("rejects a non-boolean search term recording flag", () => {
    expect(WebSearchPolicy.Update.safeParse({ recordSearchTerms: "yes" }).success).toBe(false)
  })

  it("refuses a managed policy that omits the enforcement or search term fields", () => {
    const { enforcement: _enforcement, ...withoutEnforcement } = baseManaged
    const { recordSearchTerms: _record, ...withoutRecording } = baseManaged
    expect(WebSearchPolicy.Managed.safeParse(withoutEnforcement).success).toBe(false)
    expect(WebSearchPolicy.Managed.safeParse(withoutRecording).success).toBe(false)
  })

  it("carries both fields through toManaged", () => {
    const info = WebSearchPolicy.Info.parse({ ...baseInfo, enforcement: "observe", recordSearchTerms: true })
    const managed = WebSearchPolicy.toManaged(info)
    expect(managed.enforcement).toBe("observe")
    expect(managed.recordSearchTerms).toBe(true)
  })

  it("does not let observe mode change the domain decision itself", () => {
    const managed = WebSearchPolicy.Managed.parse({
      ...baseManaged,
      blockedDomains: ["blocked.example"],
      enforcement: "observe",
    })
    expect(WebSearchPolicy.isBlocked("https://blocked.example/page", managed)).toBe(true)
  })
})

describe("WebSearchPolicy domain normalisation", () => {
  it("keeps a wildcard prefix so the agent still sees a subdomain-only rule", () => {
    expect(WebSearchPolicy.normalizeDomain(" *.Corp.Example. ")).toBe("*.corp.example")
  })

  it("keeps a www prefix on the pattern", () => {
    expect(WebSearchPolicy.normalizeDomain("WWW.Host.com")).toBe("www.host.com")
  })

  it("drops a scheme, path, query and trailing dots", () => {
    expect(WebSearchPolicy.normalizeDomain("https://Example.org./docs?q=1#top")).toBe("example.org")
  })

  it("converts a unicode pattern to its punycode form", () => {
    expect(WebSearchPolicy.normalizeDomain("Bücher.de")).toBe("xn--bcher-kva.de")
    expect(WebSearchPolicy.normalizeDomain("*.münchen.de")).toBe("*.xn--mnchen-3ya.de")
  })

  it("drops empty entries and duplicates from a list", () => {
    expect(WebSearchPolicy.normalizeDomainList(["a.com", " A.com/ ", "", "*.", "*.a.com"])).toEqual([
      "a.com",
      "*.a.com",
    ])
  })

  it("normalises domain lists when an update is saved", () => {
    const parsed = WebSearchPolicy.Update.parse({
      blockedDomains: ["*.X.com", "https://Bücher.de/"],
      allowedDomains: ["WWW.Host.com."],
    })
    expect(parsed.blockedDomains).toEqual(["*.x.com", "xn--bcher-kva.de"])
    expect(parsed.allowedDomains).toEqual(["www.host.com"])
  })

  it("carries wildcard patterns through toManaged", () => {
    const info = WebSearchPolicy.Info.parse({
      ...baseInfo,
      blockedDomains: ["*.x.com"],
      allowedDomains: ["*.corp.example"],
    })
    const managed = WebSearchPolicy.toManaged(info)
    expect(managed.blockedDomains).toContain("*.x.com")
    expect(managed.allowedDomains).toEqual(["*.corp.example"])
    expect(WebSearchPolicy.isBlocked("https://x.com/", managed)).toBe(false)
    expect(WebSearchPolicy.isBlocked("https://www.x.com/", managed)).toBe(true)
  })

  it("refuses a managed policy without a mode or lists", () => {
    expect(WebSearchPolicy.Managed.safeParse({ enabled: true }).success).toBe(false)
  })
})

describe("WebSearchPolicy host matching", () => {
  it("matches a www pattern against its bare and www hosts only", () => {
    expect(WebSearchPolicy.matchesDomain("host.com", "www.host.com")).toBe(true)
    expect(WebSearchPolicy.matchesDomain("www.host.com", "www.host.com")).toBe(true)
    expect(WebSearchPolicy.matchesDomain("a.www.host.com", "www.host.com")).toBe(true)
    expect(WebSearchPolicy.matchesDomain("other.host.com", "www.host.com")).toBe(false)
  })

  it("matches a wildcard against strict subdomains including www", () => {
    expect(WebSearchPolicy.matchesDomain("www.evil.com", "*.evil.com")).toBe(true)
    expect(WebSearchPolicy.matchesDomain("evil.com", "*.evil.com")).toBe(false)
  })

  it("matches a unicode host against a punycode pattern and the reverse", () => {
    expect(WebSearchPolicy.matchesDomain("bücher.de", "xn--bcher-kva.de")).toBe(true)
    expect(WebSearchPolicy.matchesDomain("xn--bcher-kva.de", "bücher.de")).toBe(true)
  })

  it("never matches an empty pattern", () => {
    expect(WebSearchPolicy.matchesDomain("example.com", "")).toBe(false)
    expect(WebSearchPolicy.matchesDomain("example.com", "*.")).toBe(false)
  })
})

describe("WebSearchPolicy search index", () => {
  it("offers no organisation search index choice in an update", () => {
    const update = WebSearchPolicy.Update.parse({
      searchBackend: "searxng",
      searxngUrl: "http://searxng.internal:8080",
    })
    expect(update).toEqual({})
  })

  it("drops search index fields from a managed policy", () => {
    const managed = WebSearchPolicy.Managed.parse({
      ...baseManaged,
      searchBackend: "searxng",
      searxngUrl: "http://searxng.internal:8080",
    })
    expect("searchBackend" in managed).toBe(false)
    expect("searxngUrl" in managed).toBe(false)
  })

  it("carries no search index fields through toManaged", () => {
    const managed = WebSearchPolicy.toManaged(WebSearchPolicy.Info.parse(baseInfo))
    expect("searchBackend" in managed).toBe(false)
    expect("searxngUrl" in managed).toBe(false)
  })
})

describe("WebSearchPolicy local service reachability", () => {
  it("defaults a stored policy to allowing local services", () => {
    expect(WebSearchPolicy.Info.parse(baseInfo).allowLocalServices).toBe(true)
  })

  it("refuses a managed policy that omits the local services setting", () => {
    const { allowLocalServices: _allow, ...withoutSetting } = baseManaged
    expect(WebSearchPolicy.Managed.safeParse(withoutSetting).success).toBe(false)
  })

  it("carries a switched off setting through toManaged", () => {
    const info = WebSearchPolicy.Info.parse({ ...baseInfo, allowLocalServices: false })
    expect(WebSearchPolicy.toManaged(info).allowLocalServices).toBe(false)
  })

  it("leaves the setting untouched in an update that does not name it", () => {
    expect(WebSearchPolicy.Update.parse({ mode: "allowlist" }).allowLocalServices).toBeUndefined()
    expect(WebSearchPolicy.Update.parse({ allowLocalServices: false })).toEqual({ allowLocalServices: false })
  })

  it("rejects a non-boolean setting", () => {
    expect(WebSearchPolicy.Update.safeParse({ allowLocalServices: "no" }).success).toBe(false)
    expect(WebSearchPolicy.Managed.safeParse({ ...baseManaged, allowLocalServices: 0 }).success).toBe(false)
  })
})
