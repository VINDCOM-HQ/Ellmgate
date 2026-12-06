import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const pageSource = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")

describe("Advisor page role override copy", () => {
  it("points at the Roles API field, not a role editor control that does not exist", () => {
    expect(pageSource.includes("Roles API / role editor")).toBe(false)
    expect(pageSource.includes("field of the Roles API")).toBe(true)
  })
})
