import { describe, expect, it } from "bun:test"
import site from "../../config.mjs"
import {
  docsPageTitle,
  isNoindex,
  serialiseJsonLd,
  titleSection,
  withSearchMetadata,
  type HeadEntry,
  type JsonLd,
} from "./search-metadata"

const LINE_SEPARATOR = String.fromCharCode(0x2028)

function head(canonical: string, extra: readonly HeadEntry[] = []): readonly HeadEntry[] {
  return [
    { tag: "title", content: "Troubleshooting | Ellmgate" },
    { tag: "link", attrs: { rel: "canonical", href: canonical } },
    ...extra,
  ]
}

function jsonLd(entries: readonly HeadEntry[]): JsonLd | undefined {
  const script = entries.find((entry) => entry.tag === "script" && entry.attrs?.type === "application/ld+json")
  return script?.content === undefined ? undefined : (JSON.parse(script.content) as JsonLd)
}

describe("titleSection", () => {
  it("names the app for app pages, the top group elsewhere, and nothing for Start Here", () => {
    expect(titleSection(["Apps", "Desktop"])).toBe("Desktop")
    expect(titleSection(["Admin Console", "AI Configuration"])).toBe("Admin Console")
    expect(titleSection(["Start Here"])).toBeUndefined()
    expect(titleSection([])).toBeUndefined()
  })
})

describe("docsPageTitle", () => {
  it("tells same-named pages apart by their section", () => {
    const titles = [
      docsPageTitle("Troubleshooting", ["Start Here"]),
      docsPageTitle("Troubleshooting", ["Apps", "Desktop"]),
      docsPageTitle("Troubleshooting", ["Apps", "VS Code"]),
      docsPageTitle("Troubleshooting", ["Admin Console", "System"]),
    ]
    expect(titles).toEqual([
      "Troubleshooting | Ellmgate Docs",
      "Troubleshooting - Desktop | Ellmgate Docs",
      "Troubleshooting - VS Code | Ellmgate Docs",
      "Troubleshooting - Admin Console | Ellmgate Docs",
    ])
    expect(new Set(titles).size).toBe(titles.length)
  })

  it("drops the section rather than run past 60 characters", () => {
    expect(docsPageTitle("Recovering your original AGENTS.md", ["Security and Licensing"])).toBe(
      "Recovering your original AGENTS.md | Ellmgate Docs",
    )
    expect(docsPageTitle("Audit Trail", ["Admin Console"]).length).toBeLessThanOrEqual(60)
  })

  it("does not repeat a section or the brand already in the title", () => {
    expect(docsPageTitle("Admin Console Overview", ["Admin Console"])).toBe("Admin Console Overview | Ellmgate Docs")
    expect(docsPageTitle("Ellmgate Documentation", [])).toBe("Ellmgate Documentation")
  })
})

describe("serialiseJsonLd", () => {
  it("cannot close the script element it is written into", () => {
    const value = { name: ["</script><script>alert(1)</script>&", LINE_SEPARATOR].join("") }
    const output = serialiseJsonLd(value)
    expect(output).not.toMatch(/[<>&]/)
    expect(output).not.toContain(LINE_SEPARATOR)
    expect(JSON.parse(output)).toEqual(value)
  })
})

describe("withSearchMetadata", () => {
  it("replaces the title and adds a breadcrumb to a documentation page", () => {
    const url = `${site.url}/desktop/troubleshooting/`
    const result = withSearchMetadata(head(url), site, { title: "Troubleshooting", trail: ["Apps", "Desktop"] })
    expect(result[0]).toEqual({ tag: "title", content: "Troubleshooting - Desktop | Ellmgate Docs" })
    expect(jsonLd(result)).toEqual({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Ellmgate Docs", item: `${site.url}/` },
        { "@type": "ListItem", position: 2, name: "Troubleshooting", item: url },
      ],
    })
  })

  it("describes the documentation website and its publisher on the home page", () => {
    const result = withSearchMetadata(head(`${site.url}/`), site, { title: "Ellmgate Documentation", trail: [] })
    const graph = jsonLd(result)?.["@graph"] as readonly JsonLd[]
    expect(graph.map((node) => node["@type"])).toEqual(["Organization", "WebSite"])
    expect(graph[1]?.about).toMatchObject({ "@id": `${site.homeUrl}/#software`, name: "Ellmgate" })
    expect(serialiseJsonLd(jsonLd(result) ?? {})).not.toContain("Person")
  })

  it("adds no structured data to noindex pages or pages without a canonical URL", () => {
    const noindex: HeadEntry = { tag: "meta", attrs: { name: "robots", content: "noindex" } }
    expect(isNoindex([noindex])).toBe(true)
    expect(jsonLd(withSearchMetadata(head(`${site.url}/x/`, [noindex]), site, { title: "x", trail: [] }))).toBeUndefined()
    expect(jsonLd(withSearchMetadata([{ tag: "title", content: "x" }], site, { title: "x", trail: [] }))).toBeUndefined()
  })

  it("leaves the input head untouched", () => {
    const input = head(`${site.url}/x/`)
    const before = JSON.stringify(input)
    withSearchMetadata(input, site, { title: "x", trail: [] })
    expect(JSON.stringify(input)).toBe(before)
  })
})

describe("social metadata", () => {
  const starlightSocial: readonly HeadEntry[] = [
    { tag: "meta", attrs: { property: "og:title", content: "Troubleshooting" } },
    { tag: "meta", attrs: { property: "og:type", content: "article" } },
    { tag: "meta", attrs: { property: "og:locale", content: "en-AU" } },
  ]

  function property(entries: readonly HeadEntry[], name: string): unknown {
    return entries.find((entry) => entry.tag === "meta" && entry.attrs?.property === name)?.attrs?.content
  }

  it("shares a documentation page under its full title, as an article, in Facebook's locale format", () => {
    const result = withSearchMetadata(head(`${site.url}/desktop/troubleshooting/`, starlightSocial), site, {
      title: "Troubleshooting",
      trail: ["Apps", "Desktop"],
    })
    expect(property(result, "og:title")).toBe("Troubleshooting - Desktop | Ellmgate Docs")
    expect(property(result, "og:type")).toBe("article")
    expect(property(result, "og:locale")).toBe("en_AU")
  })

  it("shares the home page as a website", () => {
    const result = withSearchMetadata(head(`${site.url}/`, starlightSocial), site, { title: "Ellmgate Documentation", trail: [] })
    expect(property(result, "og:type")).toBe("website")
    expect(property(result, "og:title")).toBe("Ellmgate Documentation")
    expect(property(result, "og:locale")).toBe("en_AU")
  })

  it("fixes the social tags on noindex pages too, and keeps one of each", () => {
    const noindex: HeadEntry = { tag: "meta", attrs: { name: "robots", content: "noindex" } }
    const result = withSearchMetadata(head(`${site.url}/x/`, [...starlightSocial, noindex]), site, { title: "x", trail: [] })
    expect(property(result, "og:locale")).toBe("en_AU")
    expect(result.filter((entry) => entry.attrs?.property === "og:title")).toHaveLength(1)
  })
})

