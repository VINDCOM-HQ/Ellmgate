import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { License } from "./license"

const schemaDir = (import.meta as ImportMeta & { dir: string }).dir
const licenseSrc = readFileSync(join(schemaDir, "license.ts"), "utf8")

describe("licence schema directory handling", () => {
  it("defines no directory or tenant id that receives special treatment", () => {
    expect(Object.keys(License)).not.toContain("UNLIMITED_TENANT_ID")
  })

  it("does not encode identifiers as character codes", () => {
    expect(licenseSrc.includes("String.fromCharCode")).toBe(false)
  })
})
