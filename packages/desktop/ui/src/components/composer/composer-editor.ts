import { createEffect, on } from "solid-js"
import { blankDraft, sameDraft, promptText, type ContentPart, type DraftParts } from "@/context/composer/draft-model"
import { useComposerDraft } from "@/context/composer/composer-draft"
import {
  appendGhostSpan,
  createTextFragment,
  currentRange,
  getCursorPosition,
  selectRange,
  setCursorPosition,
  setRangeEdge,
} from "./editor-dom"
import { buildMentionChip, isEditorNormalized, readDraftFromEditor, renderDraftInto } from "./editor-content"
import { hasOnlyEmptyText, mentionStart } from "./composer-rules"

const isAttachment = (part: ContentPart) => part.type === "image" || part.type === "media"

type ComposerEditorInput = {
  editor: () => HTMLDivElement | undefined
  interim: () => string
  onEdited: (parts: DraftParts, caret: number) => void
  onCleared: () => void
  afterEdit: () => void
}

function caretInside(editor: HTMLElement): number | undefined {
  const anchor = currentRange() ? document.getSelection()?.anchorNode : undefined
  return anchor && editor.contains(anchor) ? getCursorPosition(editor) : undefined
}

function placeCaretAfterInsert(range: Range, inserted: Node | null) {
  if (!inserted) return
  if (inserted.nodeType !== Node.TEXT_NODE) {
    range.setStartAfter(inserted)
    return
  }
  const value = inserted.textContent ?? ""
  range.setStart(inserted, value === "\u200B" ? 0 : value.length)
}

export function createComposerEditor(input: ComposerEditorInput) {
  const draft = useComposerDraft()
  const echo = { pending: false }

  const repaint = (editor: HTMLElement, parts: DraftParts) => {
    const caret = caretInside(editor)
    renderDraftInto(editor, parts, input.interim())
    if (caret !== undefined) setCursorPosition(editor, caret)
  }

  createEffect(
    on(draft.current, (parts) => {
      const editor = input.editor()
      if (!editor) return
      const inline = parts.filter((part) => !isAttachment(part))
      const fromTyping = echo.pending
      echo.pending = false
      if (isEditorNormalized(editor) && (fromTyping || sameDraft(inline, readDraftFromEditor(editor)))) return
      repaint(editor, inline)
    }),
  )

  createEffect(() => {
    const text = input.interim()
    const editor = input.editor()
    if (editor) appendGhostSpan(editor, text)
  })

  const syncFromEditor = () => {
    const editor = input.editor()
    if (!editor) return
    const typed = readDraftFromEditor(editor)
    const caret = getCursorPosition(editor)
    const attachments = draft.current().filter(isAttachment)
    if (hasOnlyEmptyText(typed) && attachments.length === 0) {
      input.onCleared()
      if (draft.dirty()) {
        echo.pending = true
        draft.set(blankDraft(), 0)
      }
      input.afterEdit()
      return
    }
    input.onEdited(typed, caret)
    echo.pending = true
    draft.set([...typed, ...attachments], caret)
    input.afterEdit()
  }

  const insertChip = (editor: HTMLElement, range: Range, part: ContentPart & { type: "file" | "agent" }) => {
    const caret = getCursorPosition(editor)
    const start = mentionStart(promptText(draft.current()), caret)
    if (start !== undefined) {
      setRangeEdge(editor, range, "start", start)
      setRangeEdge(editor, range, "end", caret)
    }
    const spacer = document.createTextNode(" ")
    range.deleteContents()
    range.insertNode(spacer)
    range.insertNode(buildMentionChip(part))
    range.setStartAfter(spacer)
  }

  const insertText = (range: Range, content: string) => {
    const pieces = createTextFragment(content)
    const tail = pieces.lastChild
    range.deleteContents()
    range.insertNode(pieces)
    placeCaretAfterInsert(range, tail)
  }

  const insertPart = (part: ContentPart) => {
    const editor = input.editor()
    const range = editor ? currentRange() : undefined
    if (!editor || !range) return false
    if (part.type === "file" || part.type === "agent") insertChip(editor, range, part)
    if (part.type === "text") insertText(range, part.content)
    range.collapse(true)
    selectRange(range)
    syncFromEditor()
    return true
  }

  return { syncFromEditor, insertPart }
}
