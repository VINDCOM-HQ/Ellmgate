import { describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import site, { shareImageUrl } from "../config.mjs"
import { BRAND_COPIES, BRANDING_MASTERS_DIR } from "./brand-assets"

const packageDir = join(import.meta.dir, "..")

function pngSize(bytes: Buffer): { width: number; height: number } {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe("brand assets", () => {
  it.each(BRAND_COPIES.map((copy) => [copy.site, copy.master]))(
    "%s is an exact copy of the Ellmgate master %s (run bun run sync:brand)",
    (target, master) => {
      const copy = readFileSync(join(packageDir, target))
      const source = readFileSync(join(packageDir, BRANDING_MASTERS_DIR, master))
      expect(copy.equals(source)).toBe(true)
    },
  )

  it("ships a share image of the size the head tags announce, and a 180x180 touch icon", () => {
    expect(pngSize(readFileSync(join(packageDir, "public", site.shareImage.path)))).toEqual({
      width: site.shareImage.width,
      height: site.shareImage.height,
    })
    expect(pngSize(readFileSync(join(packageDir, "public/apple-touch-icon.png")))).toEqual({ width: 180, height: 180 })
  })

  it("versions the share image URL with the image's own hash so link previews refetch a changed image", () => {
    const digest = createHash("sha256")
      .update(readFileSync(join(packageDir, "public", site.shareImage.path)))
      .digest("hex")
    expect(site.shareImage.version).toBe(digest.slice(0, 12))
    expect(shareImageUrl()).toBe(`https://docs.ellmgate.ai/social-share.png?v=${digest.slice(0, 12)}`)
  })
})

describe("site links", () => {
  it("sends the company mark and security reports to vindcom.com and the legal links to ellmgate.ai", () => {
    expect(site.homeUrl).toBe("https://ellmgate.ai")
    expect(site.companyUrl).toBe("https://vindcom.com")
    expect(site.securityPolicyUrl).toBe("https://vindcom.com/security")
    expect(site.privacyUrl).toBe("https://ellmgate.ai/privacy/")
    expect(site.termsUrl).toBe("https://ellmgate.ai/terms/")
  })
})
