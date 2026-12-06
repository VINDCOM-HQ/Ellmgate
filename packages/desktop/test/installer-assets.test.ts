import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import {
  INSTALLER_ASSETS,
  LINUX_ICON_SIZES,
  linuxIconPath,
  repoPath,
  WIX_BANNER,
  WIX_DIALOG,
} from "../scripts/installer/assets"
import { bmpPixel, encodeBmp8, indexColours, readBmpHeader } from "../scripts/installer/bmp"
import { licenceText } from "../scripts/installer/licence-text"

const read = (relative: string) => readFileSync(repoPath(relative), "utf8")

function pngSize(relative: string): { readonly width: number; readonly height: number } {
  const bytes = readFileSync(repoPath(relative))
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG")
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

describe("installer licence text", () => {
  it("matches licence.md, so the MSI and pkg licence pages never drift from the licence", () => {
    expect(read(INSTALLER_ASSETS.licence)).toBe(licenceText(read("licence.md")))
  })

  it("is printable ASCII without backslashes or braces, one paragraph per line", () => {
    const text = read(INSTALLER_ASSETS.licence)
    expect(text).toMatch(/^[\x20-\x7E\n]+$/)
    expect(text).not.toMatch(/[\\{}]/)
    expect(text).not.toContain("\n\n")
    expect(text).toContain("ELLMGATE FAIR-CODE LICENSE")
  })

  it("drops Markdown markup and maps typography to ASCII", () => {
    const markdown = [
      "# Title",
      "",
      "Copyright (c) 2025–2026 VINDCOM.",
      "",
      "### 1. Section",
      "",
      "Some **bold** text with `code` and a [link](https://example.test)",
      "that wraps onto a second line.",
      "",
      "1. **Item** — the Licensor’s “terms”",
      "   - nested",
      "",
      "---",
      "",
      "| Edition | Purpose |",
      "| ------- | ------- |",
      "| **Community** | Free |",
    ].join("\n")
    expect(licenceText(markdown)).toBe(
      [
        "TITLE",
        "Copyright (c) 2025-2026 VINDCOM.",
        "1. Section",
        "Some bold text with code and a link (https://example.test) that wraps onto a second line.",
        '1. Item - the Licensor\'s "terms"',
        "  - nested",
        "Community: Free",
        "",
      ].join("\n"),
    )
  })

  it("refuses characters the MSI licence page would show wrongly", () => {
    expect(() => licenceText("Price in €")).toThrow("cannot show")
    expect(() => licenceText("A {brace}")).toThrow("backslash or brace")
  })
})

describe("installer copyright", () => {
  it("states the copyright line of licence.md", () => {
    const line = read("licence.md")
      .split("\n")
      .find((entry) => entry.startsWith("Copyright (c) "))
    const bundle = JSON.parse(read("packages/desktop/src-tauri/tauri.conf.json")).bundle
    expect(line).toBeDefined()
    expect(bundle.copyright).toBe(line?.replace("Copyright (c) ", "Copyright © "))
  })
})

describe("8-bit BMP encoder", () => {
  const image = {
    width: 3,
    height: 2,
    data: Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 7, 17, 31]),
  }

  it("writes an uncompressed bottom-up 8-bit bitmap with padded rows and a sorted palette", () => {
    const bytes = encodeBmp8(image)
    expect(readBmpHeader(bytes)).toEqual({
      width: 3,
      height: 2,
      bitsPerPixel: 8,
      compression: 0,
      coloursUsed: 5,
      pixelOffset: 14 + 40 + 5 * 4,
    })
    expect(bytes.byteLength).toBe(14 + 40 + 5 * 4 + 4 * 2)
    expect(bytes.readUInt32LE(2)).toBe(bytes.byteLength)
    expect(bmpPixel(bytes, 0, 0)).toEqual([255, 0, 0])
    expect(bmpPixel(bytes, 2, 0)).toEqual([0, 0, 255])
    expect(bmpPixel(bytes, 2, 1)).toEqual([7, 17, 31])
  })

  it("refuses an image with more than 256 colours", () => {
    const width = 257
    const data = Uint8Array.from(Array.from({ length: width }, (_, pixel) => [pixel & 0xff, pixel >> 8, 0]).flat())
    expect(() => indexColours({ width, height: 1, data })).toThrow("8-bit BMP holds 256")
  })
})

describe("generated installer art", () => {
  it("has the WiX banner and dialog at the sizes WiX draws", () => {
    for (const [file, size] of [
      [INSTALLER_ASSETS.wixBanner, WIX_BANNER],
      [INSTALLER_ASSETS.wixDialog, WIX_DIALOG],
    ] as const) {
      const header = readBmpHeader(new Uint8Array(readFileSync(repoPath(file))))
      expect([header.width, header.height]).toEqual([size.width, size.height])
    }
  })

  it("has the macOS backgrounds at 1x and 2x", () => {
    expect(pngSize(INSTALLER_ASSETS.macBackground)).toEqual({ width: 620, height: 418 })
    expect(pngSize(INSTALLER_ASSETS.macBackgroundDark)).toEqual({ width: 620, height: 418 })
    expect(pngSize(INSTALLER_ASSETS.macBackground2x)).toEqual({ width: 1240, height: 836 })
    expect(pngSize(INSTALLER_ASSETS.macBackgroundDark2x)).toEqual({ width: 1240, height: 836 })
  })

  it("has the small Linux hicolor icons the Tauri icon set lacks", () => {
    for (const size of LINUX_ICON_SIZES) {
      expect(pngSize(linuxIconPath(size))).toEqual({ width: size, height: size })
    }
  })
})
