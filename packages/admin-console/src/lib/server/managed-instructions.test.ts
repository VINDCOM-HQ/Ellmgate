import { describe, expect, it } from "bun:test"
import { parseInstructionEntries } from "./managed-instructions-parse"

describe("parseInstructionEntries", () => {
  it("returns string[] entries in order", () => {
    expect(parseInstructionEntries(["Rule one", "Rule two"])).toEqual(["Rule one", "Rule two"])
  })

  it("trims and drops empty strings", () => {
    expect(parseInstructionEntries(["  hello  ", "", "   "])).toEqual(["hello"])
  })

  it("supports legacy { content } objects", () => {
    expect(parseInstructionEntries([{ content: "Legacy rule" }, { content: "  " }])).toEqual(["Legacy rule"])
  })

  it("returns empty for non-arrays", () => {
    expect(parseInstructionEntries(null)).toEqual([])
    expect(parseInstructionEntries({})).toEqual([])
  })
})
