const PATH_SHAPE = /[A-Za-z]:\\[^\s"'`<>()]+|(?:\/[\w.@%+-]+){2,}/g
const TRAILING_PUNCTUATION = /[.,;:)\]]+$/
const NON_LINK_ANCESTORS: ReadonlySet<string> = new Set(["PRE", "A", "BUTTON"])

export type FilePathRange = { start: number; end: number; path: string }

function mayContainPath(text: string): boolean {
  return text.includes("/") || text.includes("\\")
}

export function findFilePathRanges(text: string): FilePathRange[] {
  if (!mayContainPath(text)) return []
  return [...text.matchAll(PATH_SHAPE)].flatMap((match) => {
    const path = match[0].replace(TRAILING_PUNCTUATION, "")
    if (path.split(/[/\\]/).filter(Boolean).length < 2) return []
    const start = match.index ?? 0
    return [{ start, end: start + path.length, path }]
  })
}

function insideNonLink(node: Node, boundary: HTMLElement): boolean {
  for (let parent = node.parentElement; parent && parent !== boundary; parent = parent.parentElement) {
    if (NON_LINK_ANCESTORS.has(parent.tagName) || parent.hasAttribute("data-file-path")) return true
  }
  return false
}

function pathChip(path: string): HTMLSpanElement {
  const chip = document.createElement("span")
  chip.dataset.filePath = path
  chip.setAttribute("role", "link")
  chip.tabIndex = 0
  chip.textContent = path
  return chip
}

function splitIntoChips(node: Text): void {
  const text = node.nodeValue ?? ""
  const ranges = findFilePathRanges(text)
  if (ranges.length === 0) return
  const pieces: Node[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) pieces.push(document.createTextNode(text.slice(cursor, range.start)))
    pieces.push(pathChip(range.path))
    cursor = range.end
  }
  if (cursor < text.length) pieces.push(document.createTextNode(text.slice(cursor)))
  node.replaceWith(...pieces)
}

export function linkFilePaths(container: HTMLElement): void {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const candidates: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && mayContainPath(node.nodeValue ?? "") && !insideNonLink(node, container)) {
      candidates.push(node)
    }
  }
  candidates.forEach(splitIntoChips)
}

export function filePathFromEvent(event: Event): string | undefined {
  const target = event.target
  if (!(target instanceof Element)) return undefined
  return target.closest<HTMLElement>("[data-file-path]")?.dataset.filePath
}
