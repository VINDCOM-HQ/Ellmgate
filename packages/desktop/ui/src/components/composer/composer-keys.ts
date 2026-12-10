import type { DraftParts } from "@/context/composer/draft-model"
import { promptText } from "@/context/composer/draft-model"
import { getCursorPosition } from "./editor-dom"
import { historyKeyAllowed } from "./composer-rules"

type ComposerMode = "normal" | "shell"
type Popover = "at" | "slash" | null

export type ComposerKeyDeps = {
  editor: () => HTMLDivElement
  mode: () => ComposerMode
  setMode: (mode: ComposerMode) => void
  popover: () => Popover
  popoverHasChoice: () => boolean
  setPopover: (popover: Popover) => void
  composing: () => boolean
  working: () => boolean
  current: () => DraftParts
  browsingHistory: () => boolean
  toggleDictation: () => void
  insertNewline: () => void
  acceptPopover: () => void
  popoverKey: (event: KeyboardEvent) => void
  stepHistory: (direction: "up" | "down") => boolean
  abort: () => void
  submit: (event: KeyboardEvent) => void
}

type Handler = (event: KeyboardEvent, deps: ComposerKeyDeps) => boolean

const plainCtrl = (event: KeyboardEvent) => event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey

const consume = (event: KeyboardEvent) => {
  event.preventDefault()
  return true
}

function caretState(editor: HTMLElement) {
  const selection = window.getSelection()
  const anchor = selection && selection.rangeCount > 0 ? selection.anchorNode : null
  if (!selection || !anchor || !editor.contains(anchor)) return { collapsed: false, caret: 0 }
  return { collapsed: selection.isCollapsed, caret: getCursorPosition(editor) }
}

function stepOutOfPlaceholder(event: KeyboardEvent) {
  if (event.key !== "Backspace") return
  const selection = document.getSelection()
  const anchor = selection?.isCollapsed ? selection.anchorNode : null
  if (!anchor || anchor.nodeType !== Node.TEXT_NODE || selection?.anchorOffset === 0) return
  if (/^\u200B+$/.test(anchor.textContent ?? "")) selection?.collapse(anchor, 0)
}

const dictationShortcut: Handler = (event, deps) => {
  if (event.key !== "m" || !plainCtrl(event)) return false
  deps.toggleDictation()
  return consume(event)
}

const enterShell: Handler = (event, deps) => {
  if (event.key !== "!" || deps.mode() !== "normal") return false
  if (getCursorPosition(deps.editor()) !== 0) return false
  deps.setMode("shell")
  deps.setPopover(null)
  return consume(event)
}

const leaveShell: Handler = (event, deps) => {
  if (deps.mode() !== "shell") return false
  const backspaceAtStart = () => {
    const { collapsed, caret } = caretState(deps.editor())
    return collapsed && caret === 0 && promptText(deps.current()).length === 0
  }
  const exits = event.key === "Escape" || (event.key === "Backspace" && backspaceAtStart())
  if (!exits) return false
  deps.setMode("normal")
  return consume(event)
}

const softBreak: Handler = (event, deps) => {
  if (event.key !== "Enter" || !event.shiftKey) return false
  deps.insertNewline()
  return consume(event)
}

const imeEnter: Handler = (event, deps) =>
  event.key === "Enter" && (event.isComposing || deps.composing() || event.keyCode === 229)

const emptyPopoverChoice: Handler = (event, deps) => {
  if (!deps.popover() || deps.popoverHasChoice()) return false
  if (event.key !== "Enter" && event.key !== "Tab") return false
  deps.setPopover(null)
  if (event.key === "Enter") deps.submit(event)
  return consume(event)
}

const popoverNavigation: Handler = (event, deps) => {
  if (!deps.popover()) return false
  const arrows = event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Enter"
  const emacs = plainCtrl(event) && (event.key === "n" || event.key === "p")
  const action = event.key === "Tab" ? deps.acceptPopover : arrows || emacs ? () => deps.popoverKey(event) : undefined
  if (!action) return false
  action()
  return consume(event)
}

const cancelChord: Handler = (event, deps) => {
  if (!plainCtrl(event) || event.code !== "KeyG") return false
  if (deps.popover()) {
    deps.setPopover(null)
    return consume(event)
  }
  if (deps.working()) {
    deps.abort()
    event.preventDefault()
  }
  return true
}

const historyArrows: Handler = (event, deps) => {
  const direction = event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : undefined
  if (!direction) return false
  if (event.altKey || event.ctrlKey || event.metaKey) return true
  const { collapsed } = caretState(deps.editor())
  if (!collapsed) return true
  const text = promptText(deps.current())
  const allowed = historyKeyAllowed({
    direction,
    caret: getCursorPosition(deps.editor()),
    text,
    length: text.length,
    browsing: deps.browsingHistory(),
  })
  if (allowed && deps.stepHistory(direction)) event.preventDefault()
  return true
}

const submitOrDismiss: Handler = (event, deps) => {
  if (event.key === "Enter" && !event.shiftKey) deps.submit(event)
  if (event.key !== "Escape") return true
  if (deps.popover()) deps.setPopover(null)
  else if (deps.working()) deps.abort()
  return true
}

const AFTER_PLACEHOLDER_FIX: Handler[] = [
  enterShell,
  leaveShell,
  softBreak,
  imeEnter,
  emptyPopoverChoice,
  popoverNavigation,
  cancelChord,
  historyArrows,
  submitOrDismiss,
]

export function createComposerKeydown(deps: ComposerKeyDeps) {
  return (event: KeyboardEvent) => {
    if (dictationShortcut(event, deps)) return
    stepOutOfPlaceholder(event)
    AFTER_PLACEHOLDER_FIX.some((handler) => handler(event, deps))
  }
}
