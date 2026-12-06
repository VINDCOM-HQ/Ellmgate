export const GHOST_ATTR = "data-voice-ghost"

const LINE_PLACEHOLDER = "\u200B"
const PLACEHOLDER_RUN = /\u200B/g

type NodeRole = "text" | "break" | "chip" | "ghost" | "other"

type Boundary =
  | { at: "inside"; node: Node; offset: number }
  | { at: "before"; node: Node }
  | { at: "after"; node: Node; role: NodeRole }

const asElement = (node: Node): HTMLElement | undefined =>
  node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : undefined

export function isMentionChip(element: HTMLElement): boolean {
  const kind = element.dataset.type
  return kind === "file" || kind === "agent"
}

export function nodeRole(node: Node): NodeRole {
  if (node.nodeType === Node.TEXT_NODE) return "text"
  const element = asElement(node)
  if (!element) return "other"
  if (element.hasAttribute(GHOST_ATTR)) return "ghost"
  if (element.tagName === "BR") return "break"
  return isMentionChip(element) ? "chip" : "other"
}

const visibleLength = (raw: string | null) => (raw ?? "").replace(PLACEHOLDER_RUN, "").length

export function createTextFragment(content: string): DocumentFragment {
  const rows = content.split("\n")
  const keepEmptyRows = rows.length > 1
  const nodes = rows.flatMap((row, index) => {
    const lineBreak = index > 0 ? [document.createElement("br")] : []
    const text = row || keepEmptyRows ? [document.createTextNode(row || LINE_PLACEHOLDER)] : []
    return [...lineBreak, ...text]
  })
  const fragment = new DocumentFragment()
  fragment.append(...nodes)
  return fragment
}

export function getNodeLength(node: Node): number {
  const role = nodeRole(node)
  if (role === "ghost") return 0
  if (role === "break") return 1
  return visibleLength(node.textContent)
}

export function getTextLength(node: Node): number {
  const role = nodeRole(node)
  if (role === "text") return visibleLength(node.textContent)
  if (role === "ghost") return 0
  if (role === "break") return 1
  return Array.from(node.childNodes).reduce((total, child) => total + getTextLength(child), 0)
}

function findBoundary(parent: HTMLElement, offset: number): Boundary | undefined {
  let remaining = offset
  for (const node of Array.from(parent.childNodes)) {
    const role = nodeRole(node)
    const span = getNodeLength(node)
    if (remaining <= span && role === "text") return { at: "inside", node, offset: remaining }
    if (remaining <= span && (role === "chip" || role === "break")) {
      return remaining === 0 ? { at: "before", node } : { at: "after", node, role }
    }
    remaining -= span
  }
  return undefined
}

export function selectRange(range: Range) {
  document
    .getSelection()
    ?.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset)
}

function caretRangeAtEnd(parent: HTMLElement): Range {
  const range = document.createRange()
  const tail = parent.lastChild
  if (tail && tail.nodeType === Node.TEXT_NODE) {
    range.setStart(tail, tail.textContent?.length ?? 0)
  } else {
    range.selectNodeContents(parent)
  }
  range.collapse(false)
  return range
}

function caretRangeAt(boundary: Boundary): Range {
  const range = document.createRange()
  if (boundary.at === "inside") range.setStart(boundary.node, boundary.offset)
  if (boundary.at === "before") range.setStartBefore(boundary.node)
  if (boundary.at === "after") {
    const following = boundary.node.nextSibling
    const enterNextLine = boundary.role === "break" && following?.nodeType === Node.TEXT_NODE
    if (enterNextLine && following) range.setStart(following, 0)
    else range.setStartAfter(boundary.node)
  }
  range.collapse(true)
  return range
}

export function currentRange(): Range | undefined {
  const selection = document.getSelection()
  return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined
}

export function getCursorPosition(parent: HTMLElement): number {
  const caret = currentRange()
  if (!caret || !parent.contains(caret.startContainer)) return 0
  const leading = document.createRange()
  leading.selectNodeContents(parent)
  leading.setEnd(caret.startContainer, caret.startOffset)
  return getTextLength(leading.cloneContents())
}

export function setCursorPosition(parent: HTMLElement, position: number) {
  const boundary = findBoundary(parent, position)
  selectRange(boundary ? caretRangeAt(boundary) : caretRangeAtEnd(parent))
}

export function setRangeEdge(parent: HTMLElement, range: Range, edge: "start" | "end", offset: number) {
  const boundary = findBoundary(parent, offset)
  if (!boundary) return
  const isStart = edge === "start"
  if (boundary.at === "inside") {
    if (isStart) range.setStart(boundary.node, boundary.offset)
    else range.setEnd(boundary.node, boundary.offset)
    return
  }
  if (boundary.at === "before") {
    if (isStart) range.setStartBefore(boundary.node)
    else range.setEndBefore(boundary.node)
    return
  }
  if (isStart) range.setStartAfter(boundary.node)
  else range.setEndAfter(boundary.node)
}

export function removeGhostSpan(editor: HTMLElement): void {
  editor.querySelector(`[${GHOST_ATTR}]`)?.remove()
}

function buildGhost(interim: string): HTMLSpanElement {
  const ghost = document.createElement("span")
  ghost.setAttribute(GHOST_ATTR, "")
  ghost.setAttribute("contenteditable", "false")
  ghost.setAttribute("aria-hidden", "true")
  ghost.style.cssText = "user-select:none;pointer-events:none;color:var(--muted-foreground)"
  ghost.append(document.createTextNode(` ${interim}`))
  const caret = document.createElement("span")
  caret.className = "voice-cursor"
  caret.textContent = "|"
  ghost.append(caret)
  return ghost
}

export function appendGhostSpan(editor: HTMLElement, interim: string): void {
  removeGhostSpan(editor)
  if (interim) editor.appendChild(buildGhost(interim))
}
