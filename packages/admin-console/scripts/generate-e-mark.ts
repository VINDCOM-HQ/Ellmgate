import { existsSync } from "node:fs"
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import sharp from "sharp"

const ROOT = resolve(import.meta.dir, "../../..")
const BRANDING = join(ROOT, "packages/admin-console/branding")
const BRAND_ASSETS = join(ROOT, "assets/brand")
const CYAN = "#3BBFFD"
const WHITE = "#FFFFFF"
const NAVY = "#07111F"
const BLACK = "#000000"
const H = 102
const G = 28
const W = 131
const S = 56
const HG = 29
const R = 51
const BODY = 218
const ART_W = W + HG + S / 2 + BODY + R
const ART_H = 3 * H + 2 * G

function f(n: number): string {
  return Number(n.toFixed(3)).toString()
}

function parallelogram(
  tlx: number,
  tly: number,
  trx: number,
  try_: number,
  brx: number,
  bry: number,
  blx: number,
  bly: number,
  fill: string,
): string {
  return `<polygon fill="${fill}" points="${f(tlx)},${f(tly)} ${f(trx)},${f(try_)} ${f(brx)},${f(bry)} ${f(blx)},${f(bly)}"/>`
}

function roundRightBar(x0: number, y0: number, x1: number, y1: number, capX: number, fill: string): string {
  const r = (y1 - y0) / 2
  return `<path fill="${fill}" d="M${f(x0)} ${f(y0)}H${f(capX)}A${f(r)} ${f(r)} 0 0 1 ${f(capX)} ${f(y1)}H${f(x1)}Z"/>`
}

function markShapes(barFill: string): string {
  const y1 = H
  const y2 = H + G
  const y3 = 2 * H + G
  const y4 = 2 * H + 2 * G
  const y5 = 3 * H + 2 * G
  const capX = W + HG + S / 2 + BODY
  return [
    parallelogram(S, 0, S + W, 0, W, y1, 0, y1, CYAN),
    parallelogram(0, y2, W, y2, S + W, y3, S, y3, CYAN),
    parallelogram(S, y4, S + W, y4, W, y5, 0, y5, CYAN),
    roundRightBar(S + W + HG, 0, W + HG, y1, capX, barFill),
    roundRightBar(W + HG, y2, S + W + HG, y3, capX, barFill),
    roundRightBar(S + W + HG, y4, W + HG, y5, capX, barFill),
  ].join("")
}

function markGroup(barFill: string, canvas: number, inset = 0.125): string {
  const inner = canvas * (1 - 2 * inset)
  const scale = inner / ART_W
  const drawnH = ART_H * scale
  const tx = canvas * inset
  const ty = (canvas - drawnH) / 2
  return `<g transform="translate(${f(tx)} ${f(ty)}) scale(${f(scale)})">${markShapes(barFill)}</g>`
}

function svgSquare(inner: string, size: number, extras = ""): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Ellmgate">${extras}${inner}</svg>\n`
}

function innerSvg(svg: string): string {
  return svg
    .replace(/^[\s\S]*?<svg[^>]*>/i, "")
    .replace(/<\/svg>\s*$/i, "")
    .trim()
}

async function lockup(barFill: string, wordmarkFile: string): Promise<string> {
  const wordInner = innerSvg(await readFile(join(BRANDING, wordmarkFile), "utf8"))
  const canvasH = 225
  const markScale = 180 / ART_W
  const markH = ART_H * markScale
  const markY = (canvasH - markH) / 2
  const wordW = 622
  const wordH = 100
  const wordX = 218
  const wordY = (canvasH - wordH) / 2 + 4
  const canvasW = wordX + wordW + 28
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${canvasH}" width="${canvasW}" height="${canvasH}" role="img" aria-label="Ellmgate"><g transform="translate(28 ${f(markY)}) scale(${f(markScale)})">${markShapes(barFill)}</g><svg x="${wordX}" y="${f(wordY)}" width="${wordW}" height="${wordH}" viewBox="0 0 375 60">${wordInner}</svg></svg>\n`
}

const CHECK_ONLY = process.argv.includes("--check")
const drift: string[] = []

async function currentText(path: string): Promise<string | null> {
  return existsSync(path) ? await readFile(path, "utf8") : null
}

async function raster(svg: string, width: number, height: number, out: string): Promise<void> {
  if (CHECK_ONLY) {
    if (!existsSync(out)) drift.push(relative(ROOT, out))
    return
  }
  await mkdir(dirname(out), { recursive: true })
  await sharp(Buffer.from(svg), { density: 288 }).resize(width, height).png().toFile(out)
}

async function write(path: string, contents: string): Promise<void> {
  if (CHECK_ONLY) {
    if ((await currentText(path)) !== contents) drift.push(relative(ROOT, path))
    return
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}

async function copy(source: string, dest: string): Promise<void> {
  if (CHECK_ONLY) {
    if ((await currentText(dest)) !== (await currentText(source))) drift.push(relative(ROOT, dest))
    return
  }
  await mkdir(dirname(dest), { recursive: true })
  await copyFile(source, dest)
}

const markLight = svgSquare(markGroup(WHITE, 512), 512)
const markDark = svgSquare(markGroup(NAVY, 512), 512)
const appIconSource = svgSquare(
  markGroup(WHITE, 1024, 0.16),
  1024,
  `<rect width="1024" height="1024" rx="180" fill="${BLACK}"/>`,
)
const desktopAppIcon = svgSquare(
  markGroup(WHITE, 1024, 0.22),
  1024,
  `<rect x="100" y="100" width="824" height="824" rx="180" fill="${BLACK}"/>`,
)
const ogSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="Ellmgate"><rect width="1200" height="630" fill="${BLACK}"/>${markGroup(WHITE, 630, 0.28).replace('transform="', 'transform="translate(285 0) ')}</svg>\n`
const fullLight = await lockup(WHITE, "text-logo-light.svg")
const fullDark = await lockup(NAVY, "text-logo-dark.svg")

await write(join(BRANDING, "logo-mark-eg.svg"), markLight)
await write(join(BRANDING, "logo-light.svg"), markLight)
await write(join(BRANDING, "logo-mark-collapsed.svg"), markLight)
await write(join(BRANDING, "logo-dark.svg"), markDark)
await write(join(BRANDING, "app-icon-source.svg"), appIconSource)
await write(join(BRANDING, "full-logo-light.svg"), fullLight)
await write(join(BRANDING, "full-logo-dark.svg"), fullDark)
await write(join(BRANDING, "og-image.svg"), ogSvg)
await write(join(BRAND_ASSETS, "ellmgate-logo-light.svg"), markLight)
await write(join(BRAND_ASSETS, "ellmgate-logo.svg"), markDark)
await write(join(BRAND_ASSETS, "ellmgate-app-icon-logo.svg"), desktopAppIcon)
await write(join(BRAND_ASSETS, "ellmgate-full-logo-light.svg"), fullLight)
await write(join(BRAND_ASSETS, "ellmgate-full-logo.svg"), fullDark)

await raster(markLight, 512, 512, join(BRANDING, "logo-mark-eg.png"))
await raster(markLight, 512, 512, join(BRANDING, "logo-light.png"))
await raster(markLight, 512, 512, join(BRANDING, "logo-mark-collapsed.png"))
await raster(markDark, 512, 512, join(BRANDING, "logo-dark.png"))
await raster(ogSvg, 1200, 630, join(BRANDING, "og-image.png"))
await raster(markLight, 360, 360, join(BRAND_ASSETS, "ellmgate-logo-alt.png"))
await raster(desktopAppIcon, 1024, 1024, join(ROOT, "packages/desktop/app-icon.png"))
await raster(markDark, 128, 128, join(ROOT, "packages/desktop/src-tauri/icons/tray-icon-light-mode.png"))
await raster(markLight, 128, 128, join(ROOT, "packages/desktop/src-tauri/icons/tray-icon-dark-mode.png"))
await raster(appIconSource, 96, 96, join(ROOT, "packages/desktop/ui/public/favicon-96x96-v4.png"))
await raster(appIconSource, 180, 180, join(ROOT, "packages/desktop/ui/public/apple-touch-icon-v4.png"))

await write(join(BRANDING, ".asset-version"), "2026-09-23-wordmark-lockup-v1\n")

const copies: Array<[string, string]> = [
  ["logo-mark-eg.svg", "packages/desktop/ui/public/logo-mark-eg.svg"],
  ["logo-light.svg", "packages/desktop/ui/public/logo-light.svg"],
  ["logo-dark.svg", "packages/desktop/ui/public/logo-dark.svg"],
  ["full-logo-light.svg", "packages/desktop/ui/public/full-logo-light.svg"],
  ["full-logo-dark.svg", "packages/desktop/ui/public/full-logo-dark.svg"],
  ["logo-mark-eg.svg", "packages/webui/public/assets/branding/logo-mark-eg.svg"],
  ["logo-light.svg", "packages/webui/public/assets/branding/logo-light.svg"],
  ["logo-dark.svg", "packages/webui/public/assets/branding/logo-dark.svg"],
  ["logo-mark-collapsed.svg", "packages/webui/public/assets/branding/logo-mark-collapsed.svg"],
  ["full-logo-light.svg", "packages/webui/public/assets/branding/full-logo-light.svg"],
  ["full-logo-dark.svg", "packages/webui/public/assets/branding/full-logo-dark.svg"],
  ["logo-mark-eg.png", "packages/webui/public/assets/branding/logo-mark-eg.png"],
  ["logo-mark-eg.svg", "sdks/vscode/images/logo-mark-eg.svg"],
  ["logo-dark.svg", "packages/website/public/logo-dark.svg"],
  ["logo-dark.svg", "packages/webdocs/src/assets/logo-light.svg"],
  ["logo-light.svg", "packages/webdocs/src/assets/logo-dark.svg"],
]

for (const [src, dest] of copies) {
  await copy(join(BRANDING, src), join(ROOT, dest))
}

await write(join(ROOT, "packages/website/public/logos/ELLMGATE_LOGO_TRANSPARENT.svg"), markLight)
await write(join(ROOT, "packages/website/public/logos/ELLMGATE_LOGO.svg"), appIconSource)
await write(join(ROOT, "packages/website/src/assets/logo-dark.svg"), markLight)

if (CHECK_ONLY && drift.length > 0) {
  process.stderr.write(`[generate-e-mark] out of date:\n${drift.map((path) => `  ${path}`).join("\n")}\n`)
  process.exit(1)
}
process.stdout.write(
  CHECK_ONLY
    ? "[generate-e-mark] brand assets match the generator\n"
    : "[generate-e-mark] Wrote SVG masters, PNGs, and package copies\n",
)
