import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const pageSource = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")

describe("Instructions page delivery copy", () => {
  it("says the gateway adds the instructions to each request, not a file written on each agent", () => {
    expect(pageSource.includes("managed-instructions.md")).toBe(false)
    expect(/queued for delivery/i.test(pageSource)).toBe(false)
    expect(pageSource.includes("The gateway adds these instructions to every model request")).toBe(true)
  })
})
