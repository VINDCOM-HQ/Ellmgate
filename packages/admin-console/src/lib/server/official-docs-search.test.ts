import { describe, expect, it } from "bun:test"
import { isDocsPagefindUrl, isOfficialDocsPageUrl, officialDocsHits } from "#lib/server/official-docs-search.ts"

describe("official docs search results", () => {
  it("keeps titles, excerpts, and https docs links", () => {
    const hits = officialDocsHits([
      {
        title: "Install with Docker Compose",
        url: "https://docs.ellmgate.ai/deploy/docker-compose/",
        excerpt: "Operate. <mark>Docker</mark>   Compose. &lt;text&gt;",
      },
    ])
    expect(hits).toEqual([
      {
        title: "Install with Docker Compose",
        url: "https://docs.ellmgate.ai/deploy/docker-compose/",
        excerpt: "Operate. Docker Compose. <text>",
      },
    ])
  })

  it("drops links that are not the official docs site", () => {
    const hits = officialDocsHits([
      { title: "Other", url: "https://example.com/deploy/", excerpt: "no" },
      { title: "Plain", url: "http://docs.ellmgate.ai/deploy/", excerpt: "no" },
      { title: "Script", url: "javascript:alert(1)", excerpt: "no" },
      { title: "Anchor", url: "https://docs.ellmgate.ai/deploy/docker-compose/#gateway", excerpt: "yes" },
    ])
    expect(hits.map((hit) => hit.url)).toEqual(["https://docs.ellmgate.ai/deploy/docker-compose/#gateway"])
  })

  it("accepts only the docs pagefind index", () => {
    expect(isDocsPagefindUrl("https://docs.ellmgate.ai/pagefind/pagefind-entry.json?ts=1")).toBe(true)
    expect(isDocsPagefindUrl("https://docs.ellmgate.ai/pagefind/index/en-au_abc.pf_index")).toBe(true)
    expect(isDocsPagefindUrl("https://docs.ellmgate.ai/deploy/docker-compose/")).toBe(false)
    expect(isDocsPagefindUrl("https://docs.ellmgate.ai.evil.example/pagefind/pagefind-entry.json")).toBe(false)
    const withUserinfo = new URL("https://docs.ellmgate.ai/pagefind/pagefind-entry.json")
    withUserinfo.username = "viewer"
    expect(isDocsPagefindUrl(withUserinfo.href)).toBe(false)
  })

  it("accepts official doc pages and rejects other hosts", () => {
    expect(isOfficialDocsPageUrl("https://docs.ellmgate.ai/deploy/docker-compose/")).toBe(true)
    expect(isOfficialDocsPageUrl("https://docs.ellmgate.ai/pagefind/pagefind.js")).toBe(true)
    expect(isOfficialDocsPageUrl("https://ellmgate.ai/")).toBe(false)
  })
})
