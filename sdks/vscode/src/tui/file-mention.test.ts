import { describe, expect, it } from "bun:test"
import { fileMention, spanOf } from "./file-mention"

const selection = (startLine: number, endLine: number, isEmpty = false) => ({
  isEmpty,
  start: { line: startLine },
  end: { line: endLine },
})

describe("file mention", () => {
  it("mentions a whole file without a line anchor", () => {
    expect(fileMention("src/app.ts")).toBe("@src/app.ts")
  })

  it("anchors a single line", () => {
    expect(fileMention("src/app.ts", { first: 4, last: 4 })).toBe("@src/app.ts#L4")
  })

  it("anchors a line range", () => {
    expect(fileMention("src/app.ts", { first: 4, last: 9 })).toBe("@src/app.ts#L4-9")
  })
})

describe("selection span", () => {
  it("ignores an empty selection", () => {
    expect(spanOf(selection(2, 2, true))).toBeUndefined()
  })

  it("converts zero-based editor lines to one-based lines", () => {
    expect(spanOf(selection(0, 3))).toEqual({ first: 1, last: 4 })
  })
})
