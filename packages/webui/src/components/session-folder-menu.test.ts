import { describe, expect, it } from "bun:test"
import { folderNameFrom } from "./session-folder-menu"

describe("folder name validation", () => {
  it("trims the name", () => {
    expect(folderNameFrom("  Work  ")).toBe("Work")
  })

  it("matches the Gateway's limit of 100 Unicode scalar values", () => {
    expect(folderNameFrom("💡".repeat(100))).toBe("💡".repeat(100))
    expect(folderNameFrom("💡".repeat(101))).toBeNull()
  })

  it("rejects an empty or blank name", () => {
    expect(folderNameFrom("")).toBeNull()
    expect(folderNameFrom("   ")).toBeNull()
  })
})
