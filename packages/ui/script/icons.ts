import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const lucideIcons = join(here, "../../admin-console/node_modules/@lucide/svelte/dist/icons")
const target = join(here, "../src/components/display/icon-set.ts")

const glyphs: Record<string, string> = {
  archive: "archive",
  bell: "bell",
  "arrow-down-to-line": "arrow-down-to-line",
  "arrow-left": "arrow-left",
  "arrow-right": "arrow-right",
  "arrow-up": "arrow-up",
  branch: "git-branch",
  brain: "brain",
  "bubble-5": "message-circle",
  "bullet-list": "list",
  check: "check",
  "check-small": "check",
  checklist: "list-checks",
  "chevron-double-right": "chevrons-right",
  "chevron-down": "chevron-down",
  "chevron-grabber-vertical": "chevrons-up-down",
  "chevron-right": "chevron-right",
  "circle-alert": "circle-alert",
  "circle-ban-sign": "ban",
  "circle-check": "circle-check",
  "circle-info": "info",
  "circle-x": "circle-x",
  close: "x",
  "close-small": "x",
  "cloud-upload": "cloud-upload",
  code: "square-code",
  "code-lines": "text-align-start",
  collapse: "minimize-2",
  comment: "message-square-text",
  console: "terminal",
  copy: "copy",
  dash: "minus",
  "dot-grid": "grip",
  download: "download",
  edit: "square-pen",
  "edit-small-2": "square-pen",
  enter: "corner-down-left",
  expand: "maximize-2",
  eye: "eye",
  "eye-off": "eye-off",
  file: "file",
  "file-archive": "file-archive",
  "file-audio": "file-music",
  "file-code": "file-code",
  "file-config": "file-cog",
  "file-data": "file-braces",
  "file-diff": "file-diff",
  "file-font": "file-type",
  "file-image": "file-image",
  "file-key": "file-key",
  "file-lock": "file-lock",
  "file-script": "file-terminal",
  "file-sheet": "file-spreadsheet",
  "file-text": "file-text",
  "file-video": "file-video-camera",
  "folder-open": "folder-open",
  folder: "folder",
  "folder-add-left": "folder-plus",
  glasses: "glasses",
  help: "circle-question-mark",
  keyboard: "keyboard",
  "layout-left": "panel-left",
  "layout-left-full": "panel-left-close",
  "layout-left-partial": "panel-left-open",
  link: "link",
  lock: "lock",
  "log-out": "log-out",
  mail: "mail",
  "magnifying-glass": "search",
  "magnifying-glass-menu": "text-search",
  mcp: "plug",
  menu: "menu",
  models: "sparkles",
  palette: "palette",
  "pencil-line": "pencil-line",
  photo: "image",
  plus: "plus",
  "plus-small": "plus",
  refresh: "refresh-cw",
  selector: "chevrons-up-down",
  server: "server",
  "shield-alert": "shield-alert",
  "settings-gear": "settings",
  share: "share-2",
  sliders: "sliders-horizontal",
  "speech-bubble": "message-square",
  "square-arrow-top-right": "square-arrow-out-up-right",
  stop: "square",
  "sun-moon": "sun-moon",
  task: "clipboard-list",
  trash: "trash-2",
  "triangle-alert": "triangle-alert",
  "window-cursor": "app-window",
}

type Node = [string, Record<string, string>]

function readNodes(name: string): Node[] {
  const source = readFileSync(join(lucideIcons, `${name}.svelte`), "utf8")
  const found = source.match(/const iconNode = (\[.*?\]);/s)
  if (!found?.[1]) throw new Error(`no icon data for ${name}`)
  const parsed: unknown = JSON.parse(found[1])
  if (!Array.isArray(parsed)) throw new Error(`bad icon data for ${name}`)
  return parsed as Node[]
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
}

function toMarkup(nodes: Node[]): string {
  return nodes
    .map(([tag, attrs]) => {
      const rendered = Object.entries(attrs)
        .filter(([key]) => key !== "key")
        .map(([key, value]) => `${key}="${escapeAttr(String(value))}"`)
        .join(" ")
      return `<${tag} ${rendered}/>`
    })
    .join("")
}

const entries = Object.keys(glyphs)
  .sort()
  .map((name) => `  ${JSON.stringify(name)}: ${JSON.stringify(toMarkup(readNodes(glyphs[name] ?? name)))},`)

writeFileSync(
  target,
  `export const iconSet = {\n${entries.join("\n")}\n} as const\n\nexport type IconName = keyof typeof iconSet\n`,
)
