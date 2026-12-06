import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const brandPath = join(import.meta.dir, "../styles/brand-tokens.css")
const pkgPath = join(import.meta.dir, "../../package.json")

describe("ellmgate brand tokens", () => {
  it("exports styles/brand and defines canonical Trust Green / Signal Cyan", () => {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      exports?: Record<string, string>
    }
    expect(pkg.exports?.["./styles/brand"]).toBe("./src/styles/brand-tokens.css")

    const css = readFileSync(brandPath, "utf8")
    expect(css).toContain("--ellmgate-primary: #3fbf8f")
    expect(css).toContain("--ellmgate-accent: #21b6c7")
    expect(css).toContain("--ellmgate-sidebar: #07111f")
    expect(css).toContain("--ellmgate-background: #eef3f7")
    expect(css).toContain("Space Grotesk")
    expect(css).toContain("IBM Plex Mono")
    expect(css).not.toContain("#16a36a")
    expect(css).not.toContain("#8b3dd4")
    expect(css).not.toContain("#3df5a7")
    expect(css).not.toContain("#a855f7")
  })
})
