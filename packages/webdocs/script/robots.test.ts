import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import site from "../config.mjs"

const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8")

describe("robots.txt", () => {
  it("allows every crawler and names the sitemap index the build writes", () => {
    expect(robots).toContain("User-agent: *\nAllow: /\n")
    expect(robots).toContain(`Sitemap: ${site.url}${site.base}/sitemap-index.xml\n`)
    expect(robots).not.toMatch(/Disallow:\s*\/\s*$/m)
  })
})
