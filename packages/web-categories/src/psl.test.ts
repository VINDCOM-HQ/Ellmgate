import { describe, expect, it } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { parsePublicSuffixList } from "./psl"

const MINI_PSL = [
  "// ===BEGIN ICANN DOMAINS===",
  "com",
  "au",
  "com.au",
  "*.ck",
  "!www.ck",
  "// ===END ICANN DOMAINS===",
  "// ===BEGIN PRIVATE DOMAINS===",
  "blogspot.com",
  "s3.amazonaws.com",
  "*.compute.amazonaws.com",
  "!exception.hosting.example",
  "// ===END PRIVATE DOMAINS===",
].join("\n")

describe("public suffix list", () => {
  const psl = parsePublicSuffixList(MINI_PSL)

  it("recognises rules, wildcards and exceptions", () => {
    expect(psl.isPublicSuffix("com")).toBe(true)
    expect(psl.isPublicSuffix("com.au")).toBe(true)
    expect(psl.isPublicSuffix("anything.ck")).toBe(true)
    expect(psl.isPublicSuffix("www.ck")).toBe(false)
    expect(psl.isPublicSuffix("example.com")).toBe(false)
  })

  it("treats private rules and their registrable parents as private-section parents", () => {
    expect(psl.isPrivateSectionParent("blogspot.com")).toBe(true)
    expect(psl.isPrivateSectionParent("s3.amazonaws.com")).toBe(true)
    expect(psl.isPrivateSectionParent("amazonaws.com")).toBe(true)
    expect(psl.isPrivateSectionParent("compute.amazonaws.com")).toBe(true)
    expect(psl.isPrivateSectionParent("myblog.blogspot.com")).toBe(false)
    expect(psl.isPrivateSectionParent("com")).toBe(false)
    expect(psl.isPrivateSectionParent("hosting.example")).toBe(false)
  })

  it("parses the bundled snapshot", async () => {
    const bundled = parsePublicSuffixList(
      await readFile(join(import.meta.dir, "..", "data", "public_suffix_list.dat"), "utf8"),
    )
    expect(bundled.isPublicSuffix("com.au")).toBe(true)
    expect(bundled.isPublicSuffix("xxx")).toBe(true)
    expect(bundled.isPrivateSectionParent("github.io")).toBe(true)
    expect(bundled.isPrivateSectionParent("blogspot.com")).toBe(true)
    expect(bundled.isPrivateSectionParent("amazonaws.com")).toBe(true)
    expect(bundled.isPrivateSectionParent("example.com")).toBe(false)
  })
})
