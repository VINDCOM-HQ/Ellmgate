import { readFile } from "node:fs/promises"
import sharp, { type Color, type Sharp } from "sharp"
import { BRAND_SOURCES, DEEP_NAVY, MAC_BACKGROUND, repoPath, WHITE, WIX_BANNER, WIX_DIALOG } from "./assets"
import { encodeBmp8 } from "./bmp"

const RENDER_DENSITY = 288
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 }

type Placement = { readonly input: Buffer; readonly left: number; readonly top: number }
type Canvas = { readonly width: number; readonly height: number; readonly background: Color }

async function brandImage(source: keyof typeof BRAND_SOURCES, width: number, height?: number): Promise<Buffer> {
  const svg = await readFile(repoPath(BRAND_SOURCES[source]))
  return sharp(svg, { density: RENDER_DENSITY })
    .resize({ width, height, fit: "contain", background: TRANSPARENT })
    .png()
    .toBuffer()
}

async function heightOf(image: Buffer): Promise<number> {
  const { height } = await sharp(image).metadata()
  if (!height) throw new Error("rendered brand image has no height")
  return height
}

function compose(canvas: Canvas, layers: readonly Placement[]): Sharp {
  return sharp({
    create: { width: canvas.width, height: canvas.height, channels: 4, background: canvas.background },
  }).composite(layers.map((layer) => ({ input: layer.input, left: layer.left, top: layer.top })))
}

async function panel(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: DEEP_NAVY } })
    .png()
    .toBuffer()
}

async function toBmp(image: Sharp): Promise<Buffer> {
  const quantised = await image
    .flatten({ background: WHITE })
    .png({ palette: true, colours: 256, dither: 0 })
    .toBuffer()
  const { data, info } = await sharp(quantised).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return encodeBmp8({ width: info.width, height: info.height, data })
}

export async function wixBanner(): Promise<Buffer> {
  const size = 40
  const icon = await brandImage("appIcon", size, size)
  const margin = Math.round((WIX_BANNER.height - size) / 2)
  return toBmp(
    compose({ ...WIX_BANNER, background: WHITE }, [
      { input: icon, left: WIX_BANNER.width - size - margin - 4, top: margin },
    ]),
  )
}

export async function wixDialog(): Promise<Buffer> {
  const { panelWidth, height } = WIX_DIALOG
  const markSize = 112
  const wordmarkWidth = 120
  const vindcomWidth = 92
  const mark = await brandImage("markOnDark", markSize, markSize)
  const wordmark = await brandImage("wordmarkOnDark", wordmarkWidth)
  const vindcom = await brandImage("vindcomOnDark", vindcomWidth)
  const vindcomHeight = await heightOf(vindcom)
  const markTop = 64
  const navyPanel = await panel(panelWidth, height)
  return toBmp(
    compose({ ...WIX_DIALOG, background: WHITE }, [
      { input: navyPanel, left: 0, top: 0 },
      { input: mark, left: Math.round((panelWidth - markSize) / 2), top: markTop },
      { input: wordmark, left: Math.round((panelWidth - wordmarkWidth) / 2), top: markTop + markSize + 4 },
      { input: vindcom, left: Math.round((panelWidth - vindcomWidth) / 2), top: height - vindcomHeight - 24 },
    ]),
  )
}

export async function macBackground(theme: "light" | "dark", scale: 1 | 2): Promise<Buffer> {
  const width = MAC_BACKGROUND.width * scale
  const height = MAC_BACKGROUND.height * scale
  const logoWidth = 150 * scale
  const margin = 24 * scale
  const logo = await brandImage(theme === "light" ? "fullLogoOnLight" : "fullLogoOnDark", logoWidth)
  const logoHeight = await heightOf(logo)
  return compose({ width, height, background: TRANSPARENT }, [
    { input: logo, left: margin, top: height - logoHeight - margin },
  ])
    .png({ compressionLevel: 9, palette: true, colours: 256, dither: 0 })
    .toBuffer()
}

export async function linuxIcon(size: number): Promise<Buffer> {
  const icon = await brandImage("dockIcon", size, size)
  return sharp(icon).png({ compressionLevel: 9 }).toBuffer()
}
