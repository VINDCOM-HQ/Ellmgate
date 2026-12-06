import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const astroConfig = readFileSync(path.resolve(import.meta.dir, "../astro.config.mjs"), "utf8")

describe("engine config schema", () => {
  it("is never published with the web docs", () => {
    expect(astroConfig).not.toContain("config.schema.json")
    expect(astroConfig).not.toContain("publish-config-schema")
    expect(astroConfig).not.toContain("config.json")
  })
})
