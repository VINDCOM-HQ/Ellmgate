import { describe, expect, it } from "bun:test"
import { findFilePathRanges } from "./file-paths"

const paths = (text: string) => findFilePathRanges(text).map((r) => r.path)

describe("findFilePathRanges", () => {
  it("finds an absolute unix path in prose", () => {
    expect(paths("To preview now, open /Users/me/TEST/index.html KUMQUAT")).toEqual(["/Users/me/TEST/index.html"])
  })

  it("strips trailing punctuation", () => {
    expect(paths("See /etc/hosts and /var/log/app.log.")).toEqual(["/etc/hosts", "/var/log/app.log"])
    expect(paths("(open /Users/me/notes.md).")).toEqual(["/Users/me/notes.md"])
  })

  it("finds multiple paths in one string without state leaking between calls", () => {
    expect(paths("a /one/two b /three/four c")).toEqual(["/one/two", "/three/four"])
    expect(paths("just /five/six")).toEqual(["/five/six"])
    expect(paths("/seven/eight then /nine/ten")).toEqual(["/seven/eight", "/nine/ten"])
  })

  it("matches windows paths", () => {
    expect(paths("open C:\\Users\\me\\file.txt now")).toEqual(["C:\\Users\\me\\file.txt"])
  })

  it("ignores single-segment and non-path slashes", () => {
    expect(paths("either this and/or that")).toEqual([])
    expect(paths("ratio 3/4 or 1/2")).toEqual([])
    expect(paths("just /single here")).toEqual([])
    expect(paths("a relative src/foo.ts path")).toEqual([])
  })

  it("returns nothing when there are no slashes", () => {
    expect(paths("no paths here at all")).toEqual([])
  })

  it("reports correct start and end offsets", () => {
    const ranges = findFilePathRanges("go to /a/b/c.txt done")
    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.start).toBe(6)
    expect(ranges[0]!.end).toBe(16)
    expect("go to /a/b/c.txt done".slice(ranges[0]!.start, ranges[0]!.end)).toBe("/a/b/c.txt")
  })
})
