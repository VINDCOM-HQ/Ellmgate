import { test, expect, describe } from "bun:test"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"
const NOW = new Date().toISOString()

function makeInfo(overrides: Partial<WebSearchPolicy.Info> = {}): WebSearchPolicy.Info {
  return {
    id: UUID_A,
    tenantId: UUID_B,
    mode: "blocklist",
    blockedDomains: [],
    blockedCategories: [],
    allowedDomains: [],
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

describe("WebSearchPolicy", () => {
  describe("Info schema", () => {
    test("validates correct Info data", () => {
      const result = WebSearchPolicy.Info.safeParse(makeInfo())
      expect(result.success).toBe(true)
    })

    test("defaults mode to blocklist", () => {
      const result = WebSearchPolicy.Info.parse({
        ...makeInfo(),
        mode: undefined,
      })
      expect(result.mode).toBe("blocklist")
    })

    test("accepts allowlist mode", () => {
      const result = WebSearchPolicy.Info.safeParse(makeInfo({ mode: "allowlist" }))
      expect(result.success).toBe(true)
    })

    test("rejects invalid mode", () => {
      const result = WebSearchPolicy.Info.safeParse({ ...makeInfo(), mode: "invalid" })
      expect(result.success).toBe(false)
    })

    test("validates blocked categories", () => {
      const result = WebSearchPolicy.Info.safeParse(
        makeInfo({ blockedCategories: ["adult", "gambling", "social-media"] }),
      )
      expect(result.success).toBe(true)
    })
  })

  describe("Update schema", () => {
    test("accepts partial updates", () => {
      const result = WebSearchPolicy.Update.safeParse({ enabled: false })
      expect(result.success).toBe(true)
    })

    test("accepts full update", () => {
      const result = WebSearchPolicy.Update.safeParse({
        mode: "allowlist",
        blockedDomains: ["example.com"],
        blockedCategories: ["adult"],
        allowedDomains: ["docs.example.com"],
        enabled: true,
      })
      expect(result.success).toBe(true)
    })

    test("accepts empty object", () => {
      const result = WebSearchPolicy.Update.safeParse({})
      expect(result.success).toBe(true)
    })

    test("normalises category case and orders categories canonically", () => {
      const result = WebSearchPolicy.Update.parse({
        blockedCategories: ["Extremism", "piracy", "adult", "adult", "professional-networking"],
      })
      expect(result.blockedCategories).toEqual(["adult", "professional-networking", "piracy", "extremism"])
    })

    test("rejects an unknown category", () => {
      const result = WebSearchPolicy.Update.safeParse({ blockedCategories: ["invalid-category"] })
      expect(result.success).toBe(false)
    })
  })

  describe("Managed schema", () => {
    const managed = {
      mode: "blocklist",
      blockedDomains: ["blocked.example"],
      allowedDomains: [],
      blockedCategories: [],
      categoryPack: null,
      threatFeedPack: null,
      enabled: true,
      enforcement: "enforce",
      recordSearchTerms: false,
      allowLocalServices: true,
    }

    test("validates managed shape", () => {
      expect(WebSearchPolicy.Managed.safeParse(managed).success).toBe(true)
    })

    test("refuses a managed policy that omits a field", () => {
      const { blockedCategories: _categories, ...withoutCategories } = managed
      expect(WebSearchPolicy.Managed.safeParse(withoutCategories).success).toBe(false)
    })

    test("accepts category and pack references", () => {
      const result = WebSearchPolicy.Managed.safeParse({
        ...managed,
        blockedCategories: ["adult"],
        categoryPack: { version: "2026.09.28-1", sha256: "a".repeat(64) },
        threatFeedPack: { sha256: "b".repeat(64), entryCount: 3, updatedAt: NOW },
      })
      expect(result.success).toBe(true)
    })

    test("rejects a malformed pack hash", () => {
      const result = WebSearchPolicy.Managed.safeParse({
        ...managed,
        categoryPack: { version: "2026.09.28-1", sha256: "not-a-hash" },
      })
      expect(result.success).toBe(false)
    })
  })

  describe("category list", () => {
    test("exposes every category with a label and help text, and no domain lists", () => {
      expect(WebSearchPolicy.CATEGORY_DEFINITIONS.map((category) => category.id)).toEqual([
        ...WebSearchPolicy.CATEGORIES,
      ])
      for (const category of WebSearchPolicy.CATEGORY_DEFINITIONS) {
        expect(category.label.length).toBeGreaterThan(0)
        expect(category.help.length).toBeGreaterThan(0)
        expect(Object.keys(category).sort()).toEqual(["help", "id", "label", "limited"])
      }
    })
  })

  describe("normalizeDomain()", () => {
    test("lowercases domain", () => {
      expect(WebSearchPolicy.normalizeDomain("Example.COM")).toBe("example.com")
    })

    test("keeps a www prefix", () => {
      expect(WebSearchPolicy.normalizeDomain("www.example.com")).toBe("www.example.com")
    })

    test("keeps a wildcard prefix", () => {
      expect(WebSearchPolicy.normalizeDomain("*.example.com")).toBe("*.example.com")
    })

    test("strips trailing dots and slashes", () => {
      expect(WebSearchPolicy.normalizeDomain("example.com./")).toBe("example.com")
    })
  })

  describe("extractHostname()", () => {
    test("extracts hostname from URL", () => {
      expect(WebSearchPolicy.extractHostname("https://www.example.com/path")).toBe("www.example.com")
    })

    test("returns null for invalid URL", () => {
      expect(WebSearchPolicy.extractHostname("not-a-url")).toBe(null)
    })
  })

  describe("matchesDomain()", () => {
    test("exact match", () => {
      expect(WebSearchPolicy.matchesDomain("example.com", "example.com")).toBe(true)
    })

    test("subdomain match", () => {
      expect(WebSearchPolicy.matchesDomain("sub.example.com", "example.com")).toBe(true)
    })

    test("www subdomain match", () => {
      expect(WebSearchPolicy.matchesDomain("www.example.com", "example.com")).toBe(true)
    })

    test("no partial match", () => {
      expect(WebSearchPolicy.matchesDomain("notexample.com", "example.com")).toBe(false)
    })

    test("wildcard matches subdomains only", () => {
      expect(WebSearchPolicy.matchesDomain("sub.example.com", "*.example.com")).toBe(true)
    })

    test("wildcard does not match base domain", () => {
      expect(WebSearchPolicy.matchesDomain("example.com", "*.example.com")).toBe(false)
    })
  })

  describe("toManaged()", () => {
    test("carries categories separately and keeps blocked domains to the custom list", () => {
      const info = makeInfo({ blockedCategories: ["adult", "Piracy", "torrents"], blockedDomains: ["Extra.com"] })
      const pack = { version: "2026.09.28-1", sha256: "c".repeat(64) }
      const managed = WebSearchPolicy.toManaged(info, { categoryPack: pack, threatFeedPack: null })
      expect(managed.mode).toBe("blocklist")
      expect(managed.enabled).toBe(true)
      expect(managed.blockedDomains).toEqual(["extra.com"])
      expect(managed.blockedCategories).toEqual(["adult", "piracy"])
      expect(managed.categoryPack).toEqual(pack)
      expect(managed.threatFeedPack).toBeNull()
    })

    test("normalizes allowed domains", () => {
      const info = makeInfo({ allowedDomains: ["WWW.Docs.Example.COM"] })
      const managed = WebSearchPolicy.toManaged(info)
      expect(managed.allowedDomains).toEqual(["www.docs.example.com"])
    })
  })

  describe("isBlocked()", () => {
    test("returns false when disabled", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "blocklist",
        blockedDomains: ["example.com"],
        allowedDomains: [],
        enabled: false,
      }
      expect(WebSearchPolicy.isBlocked("https://example.com", managed)).toBe(false)
    })

    test("blocklist mode: blocks listed domain", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "blocklist",
        blockedDomains: ["example.com"],
        allowedDomains: [],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("https://example.com/page", managed)).toBe(true)
    })

    test("blocklist mode: allows unlisted domain", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "blocklist",
        blockedDomains: ["blocked.com"],
        allowedDomains: [],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("https://allowed.com", managed)).toBe(false)
    })

    test("blocklist mode: exception overrides block", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "blocklist",
        blockedDomains: ["example.com"],
        allowedDomains: ["docs.example.com"],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("https://docs.example.com/api", managed)).toBe(false)
      expect(WebSearchPolicy.isBlocked("https://other.example.com", managed)).toBe(true)
    })

    test("allowlist mode: blocks unlisted domain", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "allowlist",
        blockedDomains: [],
        allowedDomains: ["docs.example.com"],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("https://forbidden.com", managed)).toBe(true)
    })

    test("allowlist mode: allows listed domain", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "allowlist",
        blockedDomains: [],
        allowedDomains: ["docs.example.com"],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("https://docs.example.com/page", managed)).toBe(false)
    })

    test("returns false for invalid URL", () => {
      const managed: WebSearchPolicy.Managed = {
        mode: "blocklist",
        blockedDomains: ["example.com"],
        allowedDomains: [],
        enabled: true,
      }
      expect(WebSearchPolicy.isBlocked("not-a-url", managed)).toBe(false)
    })
  })
})
