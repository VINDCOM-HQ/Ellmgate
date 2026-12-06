import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

type IconElement = [string, Record<string, string>]

const scriptDir = fileURLToPath(new URL(".", import.meta.url))
const repoRoot = join(scriptDir, "../../..")
const consoleDir = join(repoRoot, "packages/admin-console")
const sidebarIconMapPath = join(consoleDir, "src/lib/sidebar-icon-map.ts")
const consoleIconsDir = join(consoleDir, "src/lib/components/icons")

const mockOnlyIcons: Record<string, string> = {
  "chevron-down": "chevron-down",
  lock: "lock",
  power: "power",
  moon: "moon",
  "key-round": "key-round",
  plus: "plus",
  "user-plus": "user-plus",
  "circle-help": "circle-help",
  "arrow-right": "arrow-right",
  "dollar-sign": "dollar-sign",
  "monitor-smartphone": "monitor-smartphone",
  wifi: "wifi",
  "wifi-off": "wifi-off",
  check: "check",
  copy: "copy",
}

function lucideIconsDir(): string {
  const manifest = JSON.parse(readFileSync(join(consoleDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const version = manifest.dependencies?.["@lucide/svelte"] ?? manifest.devDependencies?.["@lucide/svelte"]
  if (!version) throw new Error("@lucide/svelte is not a dependency of the admin console")
  const storeDir = join(repoRoot, "node_modules/.bun")
  const entry = readdirSync(storeDir).find((name) => name.startsWith(`@lucide+svelte@${version}+`))
  if (!entry) throw new Error(`@lucide/svelte ${version} is not installed`)
  return join(storeDir, entry, "node_modules/@lucide/svelte/dist/icons")
}

function toKebab(componentName: string): string {
  return componentName
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/([A-Za-z])(\d)/g, "$1-$2")
    .toLowerCase()
}

function consoleSidebarIcons(): { lucide: Record<string, string>; custom: Record<string, string> } {
  const source = readFileSync(sidebarIconMapPath, "utf8")
  const customImports = new Map<string, string>()
  for (const match of source.matchAll(/import (\w+) from "#lib\/components\/icons\/(\w+)\.svelte"/g)) {
    customImports.set(match[1], match[2])
  }
  const mapBody = source.match(/sidebarIconMap[^=]*=\s*\{([\s\S]*?)\n\}/)
  if (!mapBody) throw new Error("sidebarIconMap not found in sidebar-icon-map.ts")
  const lucide: Record<string, string> = {}
  const custom: Record<string, string> = {}
  for (const match of mapBody[1].matchAll(/^\s*"?([\w-]+)"?:\s*(\w+),?$/gm)) {
    const [, key, component] = match
    const customFile = customImports.get(component)
    if (customFile) custom[key] = customFile
    else lucide[key] = toKebab(component)
  }
  return { lucide, custom }
}

function resolveLucideSvelte(iconsDir: string, file: string): string {
  let current = file
  for (let i = 0; i < 5; i++) {
    const sveltePath = join(iconsDir, `${current}.svelte`)
    if (existsSync(sveltePath)) return sveltePath
    const jsPath = join(iconsDir, `${current}.js`)
    if (!existsSync(jsPath)) throw new Error(`Cannot resolve lucide icon: ${current}`)
    const redirect = readFileSync(jsPath, "utf8").match(/from "\.\/(.+?)\.svelte"/)
    if (!redirect) throw new Error(`Cannot resolve lucide icon: ${current}`)
    current = redirect[1]
  }
  throw new Error(`Resolve loop for lucide icon: ${file}`)
}

function lucideIconNode(iconsDir: string, file: string): IconElement[] {
  const path = resolveLucideSvelte(iconsDir, file)
  const node = readFileSync(path, "utf8").match(/const iconNode = (\[[\s\S]*?\]);/)
  if (!node) throw new Error(`No iconNode in ${path}`)
  return JSON.parse(node[1]) as IconElement[]
}

function customIconNode(file: string): IconElement[] {
  const source = readFileSync(join(consoleIconsDir, `${file}.svelte`), "utf8")
  const elements: IconElement[] = []
  for (const match of source.matchAll(/<(path|circle|rect|line|polyline|polygon|ellipse)\s+([^>]*?)\/>/g)) {
    const attrs: Record<string, string> = {}
    for (const attr of match[2].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[attr[1]] = attr[2]
    elements.push([match[1], attrs])
  }
  if (elements.length === 0) throw new Error(`No SVG elements in ${file}.svelte`)
  return elements
}

const iconsDir = lucideIconsDir()
const { lucide, custom } = consoleSidebarIcons()
const iconNodes: Record<string, IconElement[]> = {}
for (const [key, file] of Object.entries({ ...lucide, ...mockOnlyIcons })) {
  iconNodes[key] = lucideIconNode(iconsDir, file)
}
for (const [key, file] of Object.entries(custom)) {
  iconNodes[key] = customIconNode(file)
}

const outPath = join(scriptDir, "../src/components/console/icons.ts")
const contents = `export type IconElement = [string, Record<string, string>]

export const iconNodes: Record<string, IconElement[]> = ${JSON.stringify(iconNodes, null, 2)}
`

writeFileSync(outPath, contents)
process.stdout.write(`Wrote ${Object.keys(iconNodes).length} icons to ${outPath}\n`)
