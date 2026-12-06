import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  ReleaseNotesSchema,
  bundledReleases,
  highlightsBetween,
  parseReleaseNotes,
  stripVersionPrefix,
  type Release,
} from "./changelog"
import bundledNotes from "./release-notes.json"

const item = (title: string) => ({ title, description: `${title} desc`, media: undefined })

describe("stripVersionPrefix", () => {
  test("drops a leading v", () => {
    expect(stripVersionPrefix("v1.2.0")).toBe("1.2.0")
    expect(stripVersionPrefix("V2")).toBe("2")
    expect(stripVersionPrefix(" 3 ")).toBe("3")
    expect(stripVersionPrefix("")).toBeUndefined()
  })
})

describe("bundled release notes", () => {
  test("the notes shipped with the build are valid", () => {
    expect(ReleaseNotesSchema.safeParse(bundledNotes).success).toBe(true)
    expect(bundledReleases()).toEqual(parseReleaseNotes(bundledNotes) ?? [])
  })

  test("parses releases and gives media the highlight title as alt text", () => {
    const raw = {
      releases: [
        {
          tag: "v2",
          highlights: [
            { title: "A", description: "a", media: { type: "image", src: "release-notes/a.png" } },
            { title: "B", description: "b" },
          ],
        },
      ],
    }
    expect(parseReleaseNotes(raw)).toEqual([
      {
        tag: "v2",
        highlights: [
          { title: "A", description: "a", media: { type: "image", src: "release-notes/a.png", alt: "A" } },
          { title: "B", description: "b", media: undefined },
        ],
      },
    ])
  })

  test("refuses media that would be fetched from the network and malformed notes", () => {
    const withMedia = (src: string) => ({
      releases: [{ tag: "1", highlights: [{ title: "A", description: "a", media: { type: "image", src } }] }],
    })
    for (const src of [
      "https://ellmgate.ai/a.png",
      "//cdn.example/a.png",
      "data:image/png;base64,AA",
      "javascript:x",
    ]) {
      expect(parseReleaseNotes(withMedia(src))).toBeUndefined()
    }
    expect(
      parseReleaseNotes({ releases: [{ tag: "1", highlights: [{ title: "", description: "a" }] }] }),
    ).toBeUndefined()
    expect(parseReleaseNotes({ releases: "no" })).toBeUndefined()
    expect(parseReleaseNotes([])).toBeUndefined()
    expect(parseReleaseNotes({ releases: [], extra: true })).toBeUndefined()
  })

  test("the provider never fetches release notes at runtime", () => {
    const source = readFileSync(path.join(import.meta.dir, "release-highlights.tsx"), "utf8")
    expect(source).not.toContain("fetch")
    expect(source).not.toContain("https://")
  })
})

describe("highlightsBetween", () => {
  const releases: Release[] = [
    { tag: "v4", highlights: [item("d")] },
    { tag: "v3", highlights: [item("c"), item("d")] },
    { tag: "v2", highlights: [item("b")] },
    { tag: "v1", highlights: [item("a")] },
  ]

  test("collects from the current release up to the previously seen one, deduplicated", () => {
    expect(highlightsBetween({ releases, current: "4", previous: "v2" }).map((x) => x.title)).toEqual(["d", "c"])
  })

  test("starts at the top when the current version is unknown and runs to the end without a previous match", () => {
    expect(highlightsBetween({ releases, current: "9", previous: "0" }).map((x) => x.title)).toEqual([
      "d",
      "c",
      "b",
      "a",
    ])
  })

  test("caps at five highlights", () => {
    const many: Release[] = [{ tag: "1", highlights: ["a", "b", "c", "d", "e", "f"].map(item) }]
    expect(highlightsBetween({ releases: many })).toHaveLength(5)
  })
})
