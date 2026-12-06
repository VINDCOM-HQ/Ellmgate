import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"

const packageRoot = fileURLToPath(new URL("..", import.meta.url))
const glyphDir = join(packageRoot, "src/assets/icons/provider")
const outDir = join(packageRoot, "src/components/brand/provider-icons")
const SIZE_ATTRIBUTES = new Set(["width", "height", "xmlns", "xmlns:xlink"])

type Glyph = { id: string; viewBox: string; attributes: string; body: string }

function parseAttributes(tag: string): [string, string][] {
  return [...tag.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)].map((m) => [m[1] ?? "", m[2] ?? ""])
}

function indented(markup: string): string {
  return markup
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `    ${line}`)
    .join("\n")
}

function readGlyph(file: string): Glyph {
  const markup = readFileSync(join(glyphDir, file), "utf8")
  const root = /<svg\b[^>]*>/.exec(markup)
  const end = markup.lastIndexOf("</svg>")
  if (!root || end < 0) throw new Error(`${file} has no svg root`)
  const kept = parseAttributes(root[0]).filter(([name]) => !SIZE_ATTRIBUTES.has(name))
  const viewBox = kept.find(([name]) => name === "viewBox")?.[1]
  if (!viewBox) throw new Error(`${file} has no viewBox`)
  return {
    id: basename(file, ".svg"),
    viewBox,
    attributes: kept.map(([name, value]) => ` ${name}="${value}"`).join(""),
    body: indented(markup.slice(root.index + root[0].length, end)),
  }
}

function spriteOf(glyphs: readonly Glyph[]): string {
  const symbols = glyphs.map((glyph) => `  <symbol id="${glyph.id}"${glyph.attributes}>\n${glyph.body}\n  </symbol>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0">\n${symbols.join("\n")}\n</svg>\n`
}

function propertyKey(id: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(id) ? id : JSON.stringify(id)
}

function catalogueOf(glyphs: readonly Glyph[]): string {
  const entries = glyphs.map((glyph) => `  ${propertyKey(glyph.id)}: ${JSON.stringify(glyph.viewBox)},`)
  return [
    `const providerViewBoxes = {\n${entries.join("\n")}\n} as const`,
    "export type IconName = keyof typeof providerViewBoxes",
    "export const iconNames = Object.freeze(Object.keys(providerViewBoxes)) as readonly IconName[]",
  ].join("\n\n")
}

const glyphs = readdirSync(glyphDir)
  .filter((file) => file.endsWith(".svg"))
  .sort()
  .map(readGlyph)

writeFileSync(join(outDir, "sprite.svg"), spriteOf(glyphs))
writeFileSync(join(outDir, "types.ts"), `${catalogueOf(glyphs)}\n`)
