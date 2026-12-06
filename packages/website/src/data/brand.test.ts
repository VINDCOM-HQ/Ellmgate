import { describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { BRAND_COPIES, BRANDING_MASTERS_DIR, SHARE_IMAGE, shareImageUrl } from "./brand"

const packageDir = fileURLToPath(new URL("../..", import.meta.url))

function pngSize(bytes: Buffer): { width: number; height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe("brand assets", () => {
  it.each(BRAND_COPIES.map((copy) => [copy.site, copy.master]))(
    "%s is an exact copy of the Ellmgate master %s (run bun run sync:brand)",
    (site, master) => {
      const copy = readFileSync(join(packageDir, site))
      const source = readFileSync(join(packageDir, BRANDING_MASTERS_DIR, master))
      expect(copy.equals(source)).toBe(true)
    },
  )

  it("ships a 1200x630 share image and a 180x180 touch icon", () => {
    expect(pngSize(readFileSync(join(packageDir, "public", SHARE_IMAGE.path)))).toEqual({
      width: SHARE_IMAGE.width,
      height: SHARE_IMAGE.height,
    })
    expect(pngSize(readFileSync(join(packageDir, "public/apple-touch-icon.png")))).toEqual({ width: 180, height: 180 })
  })

  it("versions the share image URL with the image's own hash so link previews refetch a changed image", () => {
    const digest = createHash("sha256")
      .update(readFileSync(join(packageDir, "public", SHARE_IMAGE.path)))
      .digest("hex")
    expect(SHARE_IMAGE.version).toBe(digest.slice(0, 12))
    expect(shareImageUrl(new URL("https://ellmgate.ai")).href).toBe(
      `https://ellmgate.ai/og-image.png?v=${digest.slice(0, 12)}`,
    )
  })
})
