import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { buildThreatFeedPack, decodePack, parseSafetyNet } from "@ellmgate-ai/web-categories/node"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { DomainTestRequest, targetHost, testDomain, type DomainTestContext } from "./web-domain-test"

const FIXTURES = resolve(import.meta.dir, "..", "..", "..", "..", "web-category-pack", "tests", "fixtures")
const pack = decodePack(new Uint8Array(await readFile(join(FIXTURES, "tiny.pack"))))
const safetyNet = parseSafetyNet(await readFile(join(FIXTURES, "safety-net.txt"), "utf8"))
const feed = decodePack(buildThreatFeedPack(["evil-feed.test", "evil.safe-fixture.test"]).bytes)

function policy(overrides: Partial<WebSearchPolicy.Managed> = {}): WebSearchPolicy.Managed {
  return {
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
    ...overrides,
  }
}

function context(overrides: Partial<WebSearchPolicy.Managed> = {}, threatFeed = feed): DomainTestContext {
  return { policy: policy(overrides), pack, packVersion: "2026.09.28-1", safetyNet, threatFeed }
}

describe("targetHost", () => {
  it("accepts a host or a URL and returns the normalised host", () => {
    expect(targetHost("Adult-Fixture.TEST.")).toBe("adult-fixture.test")
    expect(targetHost("https://www.adult-fixture.test/path?q=1")).toBe("www.adult-fixture.test")
    expect(targetHost("adult-fixture.test/path")).toBe("adult-fixture.test")
  })

  it("refuses input that is not a host", () => {
    expect(targetHost("user@example.com")).toBeNull()
    expect(targetHost("not a host")).toBeNull()
    expect(targetHost("https://")).toBeNull()
  })

  it("rejects oversized and control-character input at the schema", () => {
    expect(DomainTestRequest.safeParse({ target: "a".repeat(2049) }).success).toBe(false)
    expect(DomainTestRequest.safeParse({ target: "example.com\u0000" }).success).toBe(false)
    expect(DomainTestRequest.safeParse({ target: "example.com", extra: true }).success).toBe(false)
  })
})

describe("testDomain", () => {
  it("reports a category block with the category label", () => {
    const result = testDomain(context({ blockedCategories: ["adult"] }), "www.adult-fixture.test")
    expect(result).toMatchObject({
      verdict: "blocked_category",
      outcome: "block",
      detail: "category",
      blockingCategory: { id: "adult", label: "Adult content" },
      packVersion: "2026.09.28-1",
    })
  })

  it("lists the host's categories even when they are not enabled", () => {
    const result = testDomain(context(), "multi-fixture.test")
    expect(result.verdict).toBe("allowed")
    expect(result.categories.map((category) => category.id)).toEqual(["adult", "gambling"])
  })

  it("checks hosts with underscore and edge hyphen labels against categories and feeds", () => {
    const categories = context({ blockedCategories: ["adult"] })
    expect(testDomain(categories, "x_y.adult-fixture.test")).toMatchObject({
      verdict: "blocked_category",
      detail: "category",
    })
    expect(testDomain(categories, "-x.adult-fixture.test").verdict).toBe("blocked_category")
    expect(testDomain(context(), "x_y.evil-feed.test")).toMatchObject({
      verdict: "blocked_threat_feed",
      detail: "threat_feed",
    })
  })

  it("reports a host that cannot be checked while categories are active", () => {
    expect(testDomain(context({ blockedCategories: ["adult"] }), "a..b.example")).toMatchObject({
      verdict: "blocked_unrecognised_host",
      outcome: "block",
      detail: "unrecognised_host",
    })
  })

  it("reports a custom domain block with the matching pattern", () => {
    const result = testDomain(context({ blockedDomains: ["custom.example"] }), "a.custom.example")
    expect(result).toMatchObject({
      verdict: "blocked_custom_domain",
      detail: "policy",
      matchedPattern: "custom.example",
    })
  })

  it("reports the allow list winning over a category", () => {
    const result = testDomain(
      context({ blockedCategories: ["adult"], allowedDomains: ["adult-fixture.test"] }),
      "adult-fixture.test",
    )
    expect(result).toMatchObject({ verdict: "allowed_by_allowlist", matchedPattern: "adult-fixture.test" })
  })

  it("reports the safety net skipping bundled categories", () => {
    const result = testDomain(context({ blockedCategories: ["malware"] }), "blocked.safe-fixture.test")
    expect(result).toMatchObject({ verdict: "allowed_by_safety_net", safetyNet: true, categories: [] })
  })

  it("still applies a threat feed under the safety net", () => {
    const result = testDomain(context(), "evil.safe-fixture.test")
    expect(result).toMatchObject({ verdict: "blocked_threat_feed", detail: "threat_feed", safetyNet: true })
  })

  it("reports allowlist mode refusing an unlisted host, including a safety net host", () => {
    expect(testDomain(context({ mode: "allowlist" }), "safe-fixture.test").verdict).toBe("blocked_not_allowlisted")
  })

  it("reports would-block in observe mode", () => {
    const result = testDomain(context({ enforcement: "observe", blockedCategories: ["adult"] }), "adult-fixture.test")
    expect(result).toMatchObject({ outcome: "would_block", verdict: "blocked_category", enforcement: "observe" })
  })

  it("reports a switched off policy", () => {
    const result = testDomain(context({ enabled: false, blockedCategories: ["adult"] }), "adult-fixture.test")
    expect(result.verdict).toBe("allowed_policy_off")
  })
})
