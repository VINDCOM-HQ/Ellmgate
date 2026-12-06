import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const pageSource = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")

describe("AGENTS.md page banner", () => {
  it("says the agent uses the assigned template, not AGENTS.md files found in folders", () => {
    expect(/each parent folder/i.test(pageSource)).toBe(false)
    expect(pageSource.includes("The agent takes its instructions from the assigned template itself")).toBe(true)
  })
})
