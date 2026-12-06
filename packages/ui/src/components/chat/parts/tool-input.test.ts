import { describe, expect, it } from "bun:test"
import { listField, scalarField, textField } from "./tool-input"

describe("tool input views", () => {
  it("reads only string text fields", () => {
    expect(textField({ filePath: "/a.ts" }, "filePath")).toBe("/a.ts")
    expect(textField({ filePath: 3 }, "filePath")).toBeUndefined()
    expect(textField(undefined, "filePath")).toBeUndefined()
  })

  it("reads scalar and list fields", () => {
    expect(scalarField({ offset: 10 }, "offset")).toBe(10)
    expect(scalarField({ offset: "10" }, "offset")).toBe("10")
    expect(scalarField({ offset: {} }, "offset")).toBeUndefined()
    expect(listField({ files: [1, 2] }, "files")).toEqual([1, 2])
    expect(listField({ files: "x" }, "files")).toBeUndefined()
  })
})
