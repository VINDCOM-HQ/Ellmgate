export const CARET_SCROLL_MARGIN = 12

export type ScrollFrame = { top: number; scrollTop: number; clientHeight: number }
export type CaretBox = { top: number; bottom: number; height: number }

export function scrollTopForCaret(frame: ScrollFrame, caret: CaretBox, margin = CARET_SCROLL_MARGIN) {
  if (caret.height === 0) return undefined
  const contentOffset = frame.scrollTop - frame.top
  const caretTop = caret.top + contentOffset
  const caretBottom = caret.bottom + contentOffset
  if (caretTop < frame.scrollTop + margin) return Math.max(0, caretTop - margin)
  const overflow = caretBottom - (frame.scrollTop + frame.clientHeight - margin)
  return overflow > 0 ? frame.scrollTop + overflow : undefined
}

function caretInside(editor: HTMLElement): Range | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return undefined
  const caret = selection.getRangeAt(0)
  return editor.contains(caret.startContainer) ? caret : undefined
}

export function revealCaret(scroller: HTMLElement | undefined, editor: HTMLElement | undefined) {
  if (!scroller || !editor) return
  const caret = caretInside(editor)
  if (!caret) return
  const frame = {
    top: scroller.getBoundingClientRect().top,
    scrollTop: scroller.scrollTop,
    clientHeight: scroller.clientHeight,
  }
  const next = scrollTopForCaret(frame, caret.getBoundingClientRect())
  if (next !== undefined) scroller.scrollTop = next
}
