import { describe, expect, it } from "bun:test"
import { HarnessVersion } from "./harness-version"

const STORED = { version: 4, workingRules: "Be brief.", improvement: { mode: "off", candidates: 2 } }

describe("HarnessVersion.settle", () => {
  it("keeps the stored version when the content is the same, whatever version the caller sends", () => {
    expect(HarnessVersion.settle(STORED, { version: 1, workingRules: "Be brief.", improvement: { mode: "off", candidates: 2 } })?.version).toBe(4)
    expect(HarnessVersion.settle({ version: 4, workingRules: "Be brief." }, { version: 9, workingRules: "Be brief." })?.version).toBe(4)
  })

  it("raises the stored version by one when the content changes, and never lowers it", () => {
    expect(HarnessVersion.settle(STORED, { version: 1, workingRules: "Be thorough." })?.version).toBe(5)
    expect(HarnessVersion.settle(STORED, { version: 40, workingRules: "Be thorough." })?.version).toBe(5)
  })

  it("starts a new harness at version 1 and passes clearing and leaving it alone through", () => {
    expect(HarnessVersion.settle(null, { version: 7, workingRules: "x" })?.version).toBe(1)
    expect(HarnessVersion.settle(STORED, null)).toBeNull()
    expect(HarnessVersion.settle(STORED, undefined)).toBeUndefined()
  })
})
