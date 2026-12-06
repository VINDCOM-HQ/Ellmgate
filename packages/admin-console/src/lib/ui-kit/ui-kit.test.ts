import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const KIT_DIR = import.meta.dir
const PACKAGE_JSON = join(KIT_DIR, "..", "..", "..", "package.json")
const INDEX = readFileSync(join(KIT_DIR, "index.ts"), "utf8")

const REEXPORT = /\bfrom\s+"([^"]+)"/g

describe("console UI kit", () => {
  it("is published as the ./ui-kit entry of the console package", () => {
    const manifest: { exports?: Record<string, string> } = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"))
    expect(manifest.exports?.["./ui-kit"]).toBe("./src/lib/ui-kit/index.ts")
  })

  it("re-exports only files that exist, by relative path, so Enterprise importers need no console aliases", () => {
    const sources = [...INDEX.matchAll(REEXPORT)].map((match) => match[1] ?? "")
    expect(sources.length).toBeGreaterThan(0)
    expect(sources.filter((source) => !source.startsWith("../"))).toEqual([])
    expect(sources.filter((source) => !existsSync(resolve(KIT_DIR, source)))).toEqual([])
  })

  it("exposes no server-only module", () => {
    expect(INDEX).not.toMatch(/\/server\//)
  })
})
