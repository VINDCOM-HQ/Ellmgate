import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SECTION_KEYS } from "#lib/server/config-pack.ts"

const pageSource = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")
const tileKeys = [...pageSource.matchAll(/\{ key: "([A-Za-z]+)", label:/g)].map((match) => match[1])

describe("Config Packs tiles", () => {
  it("only offers sections the server can export and import", () => {
    expect(tileKeys.length).toBeGreaterThan(0)
    const unknown = tileKeys.filter((key) => !(SECTION_KEYS as readonly string[]).includes(key))
    expect(unknown).toEqual([])
  })

  it("does not list Plugins in the help, because plugins are not part of a pack", () => {
    expect(pageSource.includes("Managed plugin code/packages")).toBe(false)
  })
})
