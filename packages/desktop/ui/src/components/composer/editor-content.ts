import { blankDraft, type AgentPart, type FileAttachmentPart, type DraftParts } from "@/context/composer/draft-model"
import { appendGhostSpan, createTextFragment, nodeRole } from "./editor-dom"

const LINE_PLACEHOLDER = "\u200B"
const BLOCK_TAGS = new Set(["DIV", "P"])

type MentionPart = FileAttachmentPart | AgentPart

const CHIP_STYLE = "user-select: text; cursor: default"

const mentionData = (part: MentionPart): Record<string, string> =>
  part.type === "file" ? { type: "file", path: part.path } : { type: "agent", name: part.name }

export function buildMentionChip(part: MentionPart): HTMLSpanElement {
  const chip = Object.assign(document.createElement("span"), {
    textContent: part.content,
    contentEditable: "false",
  })
  Object.assign(chip.dataset, mentionData(part))
  chip.style.cssText = CHIP_STYLE
  return chip
}

const chipToPart = (chip: HTMLElement, span: { content: string; start: number; end: number }) =>
  chip.dataset.type === "file"
    ? { type: "file" as const, path: chip.dataset.path ?? "", ...span }
    : { type: "agent" as const, name: chip.dataset.name ?? "", ...span }

export function renderDraftInto(editor: HTMLElement, parts: DraftParts, interim: string) {
  const nodes = parts.flatMap((part): Node[] => {
    if (part.type === "text") return [createTextFragment(part.content)]
    if (part.type === "file" || part.type === "agent") return [buildMentionChip(part)]
    return []
  })
  editor.replaceChildren(...nodes)
  if (interim) appendGhostSpan(editor, interim)
}

const isBreak = (node: Node | null) => !!node && nodeRole(node) === "break"

function placeholderIsAnchored(node: Node): boolean {
  const before = node.previousSibling
  if (isBreak(before)) return true
  return isBreak(node.nextSibling) && !before
}

function isCanonicalChild(node: Node): boolean {
  const role = nodeRole(node)
  if (role === "other") return false
  if (role !== "text") return true
  const raw = node.textContent ?? ""
  if (!raw.includes(LINE_PLACEHOLDER)) return true
  return raw === LINE_PLACEHOLDER && placeholderIsAnchored(node)
}

export function isEditorNormalized(editor: HTMLElement): boolean {
  return Array.from(editor.childNodes).every(isCanonicalChild)
}

function createDraftReader() {
  const parts: DraftParts = []
  let pending = ""
  let offset = 0

  const flush = () => {
    const content = pending.replace(/\r\n?/g, "\n").replaceAll(LINE_PLACEHOLDER, "")
    pending = ""
    if (!content) return
    parts.push({ type: "text", content, start: offset, end: offset + content.length })
    offset += content.length
  }

  const chip = (element: HTMLElement) => {
    flush()
    const content = element.textContent ?? ""
    parts.push(chipToPart(element, { content, start: offset, end: offset + content.length }))
    offset += content.length
  }

  const read = (node: Node) => {
    const role = nodeRole(node)
    if (role === "text") pending += node.textContent ?? ""
    if (role === "break") pending += "\n"
    if (role === "chip") chip(node as HTMLElement)
    if (role === "other") node.childNodes.forEach(read)
  }

  const finish = (): DraftParts => {
    flush()
    return parts.length > 0 ? parts : blankDraft()
  }

  const write = (text: string) => {
    pending += text
  }

  return { read, write, finish }
}

export function readDraftFromEditor(editor: HTMLElement): DraftParts {
  const reader = createDraftReader()
  const children = Array.from(editor.childNodes)
  children.forEach((child, index) => {
    reader.read(child)
    const isBlock = child.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((child as HTMLElement).tagName)
    if (isBlock && index < children.length - 1) reader.write("\n")
  })
  return reader.finish()
}
