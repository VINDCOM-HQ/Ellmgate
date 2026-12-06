import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { iconNames } from "./types"

const glyphDir = join(import.meta.dir, "../../../assets/icons/provider")
const sprite = readFileSync(join(import.meta.dir, "sprite.svg"), "utf8")
const glyphFiles: string[] = readdirSync(glyphDir)
  .filter((file) => file.endsWith(".svg"))
  .map((file) => file.slice(0, -".svg".length))

describe("provider glyph catalogue", () => {
  it("lists exactly the provider glyph sources", () => {
    expect(glyphFiles.toSorted()).toEqual([...iconNames].toSorted())
  })

  it("has one sprite symbol per listed glyph", () => {
    const symbols = [...sprite.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1])
    expect(symbols.toSorted()).toEqual([...iconNames].toSorted())
  })

  it("keeps every symbol drawable without a fixed size", () => {
    const roots = [...sprite.matchAll(/<symbol\b[^>]*>/g)].map((m) => m[0])
    expect(roots.filter((tag) => !/viewBox="[^"]+"/.test(tag) || /\b(width|height)=/.test(tag))).toEqual([])
  })
})
