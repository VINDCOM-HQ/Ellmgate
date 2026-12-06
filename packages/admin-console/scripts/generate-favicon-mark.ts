import sharp from "sharp"
import { readFile, writeFile, mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"

const PACKAGE_ROOT = resolve(import.meta.dir, "..")
const BRANDING_DIR = join(PACKAGE_ROOT, "branding")
const MARK_SVG = join(BRANDING_DIR, "app-icon-source.svg")

const TILE_BG = { r: 0, g: 0, b: 0, alpha: 255 }
const MARK_VIEWBOX_SIZE = 1024

function createIcoFromPngs(images: Array<{ width: number; height: number; data: Buffer }>): Buffer {
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const entries: Buffer[] = []
  let offset = 6 + 16 * count

  for (const image of images) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(image.width >= 256 ? 0 : image.width, 0)
    entry.writeUInt8(image.height >= 256 ? 0 : image.height, 1)
    entry.writeUInt8(0, 2)
    entry.writeUInt8(0, 3)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(image.data.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += image.data.length
  }

  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)])
}

async function rasterizeMark(size: number, background?: sharp.Color): Promise<Buffer> {
  const rendered = sharp(await readFile(MARK_SVG), { density: 288 }).resize(size, size)
  if (background) {
    return rendered.flatten({ background }).png().toBuffer()
  }
  return rendered.png().toBuffer()
}

async function writeFaviconSvg(): Promise<void> {
  const mark = await readFile(MARK_SVG, "utf8")
  const inner = mark
    .replace(/<svg[^>]*>/, "")
    .replace(/<\/svg>\s*$/, "")
    .trim()

  const scale = 32 / MARK_VIEWBOX_SIZE

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 32 32" role="img" aria-label="Ellmgate">
  <g transform="scale(${scale.toFixed(5)})">
    ${inner}
  </g>
</svg>
`
  await writeFile(join(BRANDING_DIR, "favicon.svg"), svg)
}

async function main(): Promise<void> {
  await mkdir(BRANDING_DIR, { recursive: true })

  const icoSizes = [16, 32, 48]
  const icoImages = await Promise.all(
    icoSizes.map(async (size) => {
      const data = await rasterizeMark(size)
      return { width: size, height: size, data }
    }),
  )

  await Promise.all([
    writeFile(join(BRANDING_DIR, "favicon.ico"), createIcoFromPngs(icoImages)),
    writeFile(join(BRANDING_DIR, "apple-touch-icon.png"), await rasterizeMark(180, TILE_BG)),
    writeFaviconSvg(),
  ])

  console.log("[generate-favicon] Wrote favicon.svg, favicon.ico, apple-touch-icon.png")
}

await main()
