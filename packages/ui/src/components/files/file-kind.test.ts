import { describe, expect, test } from "bun:test"
import { fileGlyph } from "./file-kind"

describe("fileGlyph", () => {
  test("directories use folder glyphs", () => {
    expect(fileGlyph("src", "directory")).toBe("folder")
    expect(fileGlyph("src", "directory", true)).toBe("folder-open")
  })

  test("known names win over extensions", () => {
    expect(fileGlyph("/repo/bun.lock", "file")).toBe("file-lock")
    expect(fileGlyph("C:\\repo\\Dockerfile", "file")).toBe("file-config")
  })

  test("extensions map to categories case-insensitively", () => {
    expect(fileGlyph("src/app.TSX", "file")).toBe("file-code")
    expect(fileGlyph("data/config.yaml", "file")).toBe("file-data")
    expect(fileGlyph("docs/readme.md", "file")).toBe("file-text")
  })

  test("unknown or missing extensions fall back to a plain file", () => {
    expect(fileGlyph("notes", "file")).toBe("file")
    expect(fileGlyph("archive.unknownext", "file")).toBe("file")
  })
})
