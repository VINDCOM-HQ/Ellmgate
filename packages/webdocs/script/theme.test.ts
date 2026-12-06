import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const textExtensions = /\.(astro|css|mjs|ts|json|txt|svg|md)$/
const foreignMarkers = [/sst\.dev/i, /opencode/i, /toolbeam/i, /social-cards/i, /\bSST\b/]

function textFiles(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return textFiles(full)
    return textExtensions.test(entry.name) ? [full] : []
  })
}

function read(relative: string): string {
  return readFileSync(path.join(root, relative), "utf8")
}

describe("docs theme", () => {
  it("builds its palette on the shared Ellmgate brand and role tokens", () => {
    const config = read("astro.config.mjs")
    expect(config).toContain("@ellmgate-ai/ui/styles/brand")
    expect(config).toContain("../ui/src/theme/roles.css")
    expect(existsSync(path.join(root, "../ui/src/theme/roles.css"))).toBe(true)
  })

  it("maps Starlight colours to role tokens rather than literal colours", () => {
    const palette = read("src/styles/palette.css")
    expect(palette).toContain("--sl-color-bg: var(--background)")
    expect(palette).toContain("--sl-color-accent: var(--primary)")
    expect(palette).not.toMatch(/#[0-9a-f]{3,8}\b|hsla?\(|rgba?\(/i)
  })

  it("carries no upstream theme, share or social-card leftovers", () => {
    const files = [
      "astro.config.mjs",
      "config.mjs",
      "sidebar.mjs",
      "package.json",
      "README.md",
      ...["src/styles", "src/components", "src/assets", "public"].flatMap((dir) =>
        textFiles(path.join(root, dir)).map((file) => path.relative(root, file)),
      ),
    ]
    const hits = files.flatMap((file) => {
      const text = read(file)
      return foreignMarkers.filter((marker) => marker.test(text)).map((marker) => `${file}: ${marker}`)
    })
    expect(hits).toEqual([])
    expect(existsSync(path.join(root, "public/theme.json"))).toBe(false)
    expect(existsSync(path.join(root, "src/theme"))).toBe(false)
  })
})
