import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = fileURLToPath(new URL(".", import.meta.url))
const lucideIconDir = join(scriptDir, "../../admin-console/node_modules/@lucide/svelte/dist/icons")
const outputFile = join(scriptDir, "../src/lib/site-icons.ts")

const glyphNames = [
  "arrow-up",
  "beaker",
  "box",
  "chart-no-axes-column",
  "chevron-down",
  "circle-plus",
  "cpu",
  "eye",
  "fingerprint-pattern",
  "folder",
  "image",
  "key",
  "lock",
  "message-circle",
  "message-circle-more",
  "mic",
  "panel-left",
  "plug",
  "plus",
  "scan-line",
  "scroll-text",
  "send",
  "shield",
  "shield-alert",
  "sparkles",
  "terminal",
  "user",
  "users",
  "wand-sparkles",
]

type SvgElement = readonly [string, Readonly<Record<string, string>>]

function isSvgElement(value: unknown): value is SvgElement {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "object" &&
    value[1] !== null
  )
}

function loadGlyph(name: string): SvgElement[] {
  const svelteSource = readFileSync(join(lucideIconDir, `${name}.svelte`), "utf8")
  const literal = /const iconNode = (\[.*?\]);/s.exec(svelteSource)?.[1]
  if (literal === undefined) throw new Error(`Lucide glyph ${name} has no iconNode`)
  const parsed: unknown = JSON.parse(literal)
  if (!Array.isArray(parsed) || !parsed.every(isSvgElement)) {
    throw new Error(`Lucide glyph ${name} has an unexpected iconNode shape`)
  }
  return parsed
}

function attributeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
}

function elementMarkup([tag, attributes]: SvgElement): string {
  const rendered = Object.entries(attributes)
    .filter(([key]) => key !== "key")
    .map(([key, value]) => ` ${key}="${attributeText(String(value))}"`)
    .join("")
  return `<${tag}${rendered}/>`
}

function glyphLine(name: string): string {
  const markup = loadGlyph(name).map(elementMarkup).join("")
  return `  ${JSON.stringify(name)}: ${JSON.stringify(markup)},`
}

const lines = [...glyphNames].sort().map(glyphLine)
const moduleText = [
  "export const siteIcons = {",
  ...lines,
  "} as const",
  "",
  "export type SiteIconName = keyof typeof siteIcons",
  "",
].join("\n")

writeFileSync(outputFile, moduleText)
process.stdout.write(`Wrote ${lines.length} Lucide glyphs to ${outputFile}\n`)
