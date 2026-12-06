const TYPOGRAPHY: Readonly<Record<string, string>> = {
  "–": "-",
  "—": "-",
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "…": "...",
  " ": " ",
  "©": "(c)",
}

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/
const RTF_SPECIAL = /[\\{}]/

const LIST_ITEM = /^(\s*)(?:[-*]|\d+\.)\s+/
const HEADING = /^(#{1,6})\s+(.*)$/
const RULE = /^-{3,}\s*$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_SEPARATOR = /^\s*\|[\s:|-]+\|\s*$/

function toAscii(text: string): string {
  return [...text].map((character) => TYPOGRAPHY[character] ?? character).join("")
}

function inline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => {
      const plainLabel = label.replace(/`/g, "")
      return plainLabel === url ? url : `${plainLabel} (${url})`
    })
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
}

function tableCells(row: string): readonly string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => inline(cell.trim()))
}

type Block = { readonly lines: readonly string[]; readonly table: boolean }

function blocks(markdown: string): readonly Block[] {
  const paragraphs = markdown.replace(/\r\n/g, "\n").split(/\n\s*\n/)
  return paragraphs
    .map((paragraph) => paragraph.split("\n").filter((line) => line.trim().length > 0))
    .filter((lines) => lines.length > 0)
    .map((lines) => ({ lines, table: lines.every((line) => TABLE_ROW.test(line)) }))
}

function tableLines(lines: readonly string[]): readonly string[] {
  const separator = lines.findIndex((line) => TABLE_SEPARATOR.test(line))
  const body = separator >= 0 ? lines.slice(separator + 1) : lines
  return body.map((row) => tableCells(row).join(": "))
}

function headingLine(level: number, text: string): string {
  const plain = inline(text)
  return level <= 2 ? plain.toUpperCase() : plain
}

type Prose = { readonly lines: readonly string[]; readonly open: boolean }

function listLine(raw: string, match: RegExpExecArray): string {
  const indent = "  ".repeat(Math.floor((match[1]?.length ?? 0) / 2))
  const marker = raw.trim().split(/\s+/)[0] ?? "-"
  return `${indent}${marker === "*" ? "-" : marker} ${inline(raw.slice(match[0].length).trim())}`
}

function proseLine(prose: Prose, raw: string): Prose {
  const heading = HEADING.exec(raw)
  if (heading) return { lines: [...prose.lines, headingLine(heading[1]?.length ?? 1, heading[2] ?? "")], open: false }
  if (RULE.test(raw)) return { lines: prose.lines, open: false }
  const list = LIST_ITEM.exec(raw)
  if (list) return { lines: [...prose.lines, listLine(raw, list)], open: true }
  const text = inline(raw.trim())
  const previous = prose.lines.at(-1)
  if (prose.open && previous !== undefined)
    return { lines: [...prose.lines.slice(0, -1), `${previous} ${text}`], open: true }
  return { lines: [...prose.lines, text], open: true }
}

function proseLines(lines: readonly string[]): readonly string[] {
  return lines.reduce<Prose>(proseLine, { lines: [], open: false }).lines
}

function assertPlain(line: string): string {
  if (!PRINTABLE_ASCII.test(line)) {
    throw new Error(`licence text has a character the installers cannot show: ${JSON.stringify(line)}`)
  }
  if (RTF_SPECIAL.test(line)) {
    throw new Error(`licence text has a backslash or brace the MSI licence page cannot show: ${JSON.stringify(line)}`)
  }
  return line
}

export function licenceText(markdown: string): string {
  const lines = blocks(toAscii(markdown)).flatMap((block) =>
    block.table ? tableLines(block.lines) : proseLines(block.lines),
  )
  return `${lines.map(assertPlain).join("\n")}\n`
}
