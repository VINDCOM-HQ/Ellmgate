import { describe, expect, test } from "bun:test"
import { clipFileName, fileNameOf, parentDirOf } from "./file-path"

describe("fileNameOf", () => {
  test("takes the final segment whatever the separator", () => {
    expect(fileNameOf("src/app/main.ts")).toBe("main.ts")
    expect(fileNameOf("C:\\work\\notes.md")).toBe("notes.md")
    expect(fileNameOf("mixed\\dir/file.txt")).toBe("file.txt")
  })

  test("skips trailing separators and handles missing input", () => {
    expect(fileNameOf("src/app/")).toBe("app")
    expect(fileNameOf("src\\app\\\\")).toBe("app")
    expect(fileNameOf("plain")).toBe("plain")
    expect(fileNameOf("")).toBe("")
    expect(fileNameOf(undefined)).toBe("")
  })
})

describe("parentDirOf", () => {
  test("joins the parent with forward slashes and ends with one", () => {
    expect(parentDirOf("src/app/main.ts")).toBe("src/app/")
    expect(parentDirOf("C:\\work\\notes.md")).toBe("C:/work/")
    expect(parentDirOf("/abs/dir/")).toBe("/abs/")
  })

  test("gives a lone slash for a bare name and nothing for missing input", () => {
    expect(parentDirOf("main.ts")).toBe("/")
    expect(parentDirOf("")).toBe("")
    expect(parentDirOf(undefined)).toBe("")
  })
})

describe("clipFileName", () => {
  test("leaves names within the limit alone", () => {
    expect(clipFileName("dir/short.ts")).toBe("short.ts")
    expect(clipFileName(undefined)).toBe("")
  })

  test("keeps the extension when the stem is shortened", () => {
    expect(clipFileName("a/averyveryverylongname.tsx", 12)).toBe("averyve….tsx")
    expect(clipFileName("a/averyveryverylongname.tsx", 12)).toHaveLength(12)
  })

  test("treats a leading dot or no dot as no extension", () => {
    expect(clipFileName(".environmentfile", 8)).toBe(".enviro…")
    expect(clipFileName("README_LONG_NAME", 8)).toBe("README_…")
  })

  test("clips the whole name when the extension fills the limit", () => {
    expect(clipFileName("name.verylongextension", 6)).toBe("name.…")
  })
})
