import type { AttachmentBlock, MessageBlock, PromptMessage } from "@ellmgate-ai/sdk"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { type Accessor, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { useModalStack } from "../../../providers/modal-stack"
import { useKitStrings } from "../../../providers/kit-strings"
import { Icon } from "../../display/icon"
import { Lightbox } from "../../overlays/lightbox"
import { CopyTextButton } from "./copy-button"
import { isImageFile, mentionsIn, splitAtMentions, typedTextBlock, viewerAttachments } from "./user-message-segments"

const OVERFLOW_SLACK_PX = 2

function createClampToggle(content: Accessor<string>) {
  const [box, setBox] = createSignal<HTMLDivElement>()
  const [open, setOpen] = createSignal(false)
  const [clipped, setClipped] = createSignal(false)

  const remeasure = () => {
    const el = box()
    if (el && !open()) setClipped(el.scrollHeight > el.clientHeight + OVERFLOW_SLACK_PX)
  }
  createResizeObserver(box, remeasure)
  createEffect(() => {
    content()
    remeasure()
  })

  const flip = () => {
    if (clipped()) setOpen(!open())
  }
  return { open, clipped, setBox, flip }
}

function AttachmentTile(props: { file: AttachmentBlock }) {
  const i18n = useKitStrings()
  const dialogs = useModalStack()
  const imageUrl = () => (isImageFile(props.file) ? props.file.url : "")
  const showLarge = () => {
    const src = imageUrl()
    if (src) dialogs.open(() => <Lightbox src={src} alt={props.file.fileName} />)
  }
  const label = () => props.file.fileName ?? i18n.t("kit.bubble.attachment")

  return (
    <div data-slot="user-turn-file" data-type={isImageFile(props.file) ? "image" : "file"} onClick={showLarge}>
      <Show
        when={imageUrl()}
        fallback={
          <span data-slot="user-turn-file-icon">
            <Icon name="folder" />
          </span>
        }
      >
        <img data-slot="user-turn-file-img" src={imageUrl()} alt={label()} />
      </Show>
    </div>
  )
}

export function UserMessageView(props: { message: PromptMessage; blocks: MessageBlock[] }) {
  const i18n = useKitStrings()
  const block = createMemo(() => typedTextBlock(props.blocks))
  const text = () => block()?.text ?? ""
  const attachments = createMemo(() => viewerAttachments(props.blocks))
  const pieces = createMemo(() => splitAtMentions(text(), mentionsIn(props.blocks)))
  const clamp = createClampToggle(text)
  const expandLabel = () => i18n.t(clamp.open() ? "kit.bubble.collapse" : "kit.bubble.expand")

  return (
    <div data-component="user-turn" data-expanded={clamp.open()} data-can-expand={clamp.clipped()}>
      <Show when={attachments().length}>
        <div data-slot="user-turn-files">
          <For each={attachments()}>{(file) => <AttachmentTile file={file} />}</For>
        </div>
      </Show>
      <Show when={text()}>
        <div data-slot="user-turn-text" data-chat-block={block()?.id} ref={clamp.setBox} onClick={clamp.flip}>
          <For each={pieces()}>{(piece) => <span data-highlight={piece.type}>{piece.text}</span>}</For>
          <button
            type="button"
            data-slot="user-turn-expand"
            aria-label={expandLabel()}
            onClick={(event) => {
              event.stopPropagation()
              clamp.flip()
            }}
          >
            <Icon size="sm" name="chevron-down" />
          </button>
          <div data-slot="user-turn-copy">
            <CopyTextButton text={text} stopPropagation />
          </div>
        </div>
      </Show>
    </div>
  )
}
