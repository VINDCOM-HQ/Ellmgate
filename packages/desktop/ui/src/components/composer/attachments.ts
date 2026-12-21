import { onCleanup, onMount } from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useComposerDraft, type ContentPart } from "@/context/composer/composer-draft"
import { useLocale } from "@/context/locale/locale"
import { getCursorPosition } from "./editor-dom"
import { carriesFiles, classifyPaste, isAcceptedAttachmentType } from "./attachment-rules"

export { ACCEPTED_FILE_TYPES, ACCEPTED_IMAGE_TYPES } from "./attachment-rules"

type PromptAttachmentsInput = {
  acceptedFiles: () => readonly string[]
  editor: () => HTMLDivElement | undefined
  isFocused: () => boolean
  isDialogActive: () => boolean
  setDragging: (value: boolean) => void
  addPart: (part: ContentPart) => void
}

function readAsDataUrl(file: File): Promise<string | undefined> {
  const loader = new FileReader()
  const result = new Promise<string | undefined>((resolve) => {
    loader.onload = () => resolve(String(loader.result))
    loader.onerror = () => resolve(undefined)
  })
  loader.readAsDataURL(file)
  return result
}

export function createPromptAttachments(input: PromptAttachmentsInput) {
  const i18n = useLocale()
  const draft = useComposerDraft()

  const attachImage = async (file: File) => {
    if (!input.acceptedFiles().includes(file.type)) return
    const dataUrl = await readAsDataUrl(file)
    const editor = input.editor()
    if (!dataUrl || !editor || !input.acceptedFiles().includes(file.type)) return
    const caret = draft.cursor() ?? getCursorPosition(editor)
    const image: ContentPart = { type: "image", id: crypto.randomUUID(), filename: file.name, mime: file.type, dataUrl }
    draft.set([...draft.current(), image], caret)
  }

  const detachImage = (id: string) => {
    const remaining = draft.current().filter((part) => !(part.type === "image" && part.id === id))
    draft.set(remaining, draft.cursor())
  }

  const attachAll = async (files: File[]) => {
    for (const file of files) await attachImage(file)
  }

  const warnUnsupportedPaste = (noFileInput: boolean) => {
    const title = i18n.t("compose.paste.rejected.title")
    showToast({ title, description: i18n.t(noFileInput ? "compose.attachment.modelUnsupported" : "compose.paste.rejected.body") })
  }

  const onPaste = async (event: ClipboardEvent) => {
    const clipboard = input.isFocused() ? event.clipboardData : null
    if (!clipboard) return
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(clipboard.items)
    const intent = classifyPaste(items, input.acceptedFiles())
    if (intent.kind === "attach") return attachAll(intent.entries.flatMap((entry) => entry.getAsFile() ?? []))
    const pasted = clipboard.getData("text/plain")
    if (pasted) input.addPart({ type: "text", content: pasted, start: 0, end: 0 })
    else if (intent.kind === "unsupported") {
      warnUnsupportedPaste(items.some((item) => item.kind === "file" && isAcceptedAttachmentType(item.type)))
    }
  }

  const onDragOver = (event: DragEvent) => {
    if (input.isDialogActive()) return
    event.preventDefault()
    if (input.acceptedFiles().length > 0 && carriesFiles(event.dataTransfer?.types)) input.setDragging(true)
  }

  const onDragLeave = (event: DragEvent) => {
    if (input.isDialogActive()) return
    if (!event.relatedTarget) input.setDragging(false)
  }

  const onDrop = async (event: DragEvent) => {
    if (input.isDialogActive()) return
    event.preventDefault()
    input.setDragging(false)
    await attachAll(Array.from(event.dataTransfer?.files ?? []))
  }

  const listeners = [
    ["dragover", onDragOver],
    ["dragleave", onDragLeave],
    ["drop", onDrop],
  ] as const

  onMount(() => listeners.forEach(([name, handler]) => document.addEventListener(name, handler)))
  onCleanup(() => listeners.forEach(([name, handler]) => document.removeEventListener(name, handler)))

  return {
    addImageAttachment: attachImage,
    removeImageAttachment: detachImage,
    handlePaste: onPaste,
  }
}
