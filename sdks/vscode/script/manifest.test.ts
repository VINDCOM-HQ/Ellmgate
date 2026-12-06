import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..")
const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"))

function pngSize(file: string): { readonly width: number; readonly height: number } {
  const bytes = readFileSync(file)
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe("extension manifest branding", () => {
  it("names VINDCOM as author and links the product site", () => {
    expect(manifest.author).toEqual({ name: "VINDCOM", url: "https://vindcom.com" })
    expect(manifest.homepage).toBe("https://ellmgate.ai")
    expect(manifest.publisher).toBe("vindcom")
    expect(manifest.displayName).toBe("Ellmgate")
  })

  it("keeps the square Ellmgate icon the Marketplace needs", () => {
    expect(manifest.icon).toBe("images/icon.png")
    const icon = path.join(ROOT, manifest.icon)
    expect(existsSync(icon)).toBe(true)
    const size = pngSize(icon)
    expect(size.width).toBe(size.height)
    expect(size.width).toBeGreaterThanOrEqual(128)
  })
})
