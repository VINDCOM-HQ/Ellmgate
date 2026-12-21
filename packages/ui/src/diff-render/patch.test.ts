import { expect, test } from "bun:test"
import { parsedFilePatch } from "./patch"

test("keeps original hunk offsets and lines that resemble file headers", () => {
  const patch = [
    "===================================================================",
    "--- C:/project/with space/file.ts",
    "+++ C:/project/with space/file.ts",
    "@@ -18,2 +18,2 @@",
    "--- previous line",
    "+  replacement",
    " same",
    "",
  ].join("\n")
  const file = parsedFilePatch("with space/file.ts", patch)
  expect(file?.name).toBe("with space/file.ts")
  expect(file?.hunks).toHaveLength(1)
  expect(file?.hunks[0]).toMatchObject({
    additionStart: 18,
    deletionStart: 18,
    hunkContent: [
      { type: "change", additions: ["  replacement\n"], deletions: ["-- previous line\n"] },
      { type: "context", lines: ["same\n"] },
    ],
  })
})

test("retains separate offsets for non-adjacent replacements", () => {
  const patch = "@@ -4,1 +4,1 @@\n-a\n+b\n@@ -95,1 +95,1 @@\n-c\n+d\n"
  const file = parsedFilePatch("README.md", patch)
  expect(file?.hunks.map(({ additionStart }) => additionStart)).toEqual([4, 95])
})

test("returns no text diff for a header-only change", () => {
  expect(parsedFilePatch("empty.txt", "--- empty.txt\n+++ empty.txt\n")).toBeUndefined()
})
