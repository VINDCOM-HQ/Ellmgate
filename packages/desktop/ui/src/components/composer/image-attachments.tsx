import { For, Show, type Component } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import type { ImageAttachmentPart } from "@/context/composer/draft-model"

type PromptImageAttachmentsProps = {
  attachments: ImageAttachmentPart[]
  onOpen: (attachment: ImageAttachmentPart) => void
  onRemove: (id: string) => void
  removeLabel: string
}

const Thumbnail: Component<{ attachment: ImageAttachmentPart; onOpen: () => void }> = (props) => (
  <Show
    when={props.attachment.mime.startsWith("image/")}
    fallback={
      <div class="flex size-16 items-center justify-center rounded-md border border-border-strong bg-inset">
        <Icon name="folder" class="size-6 text-muted-foreground" />
      </div>
    }
  >
    <img
      src={props.attachment.dataUrl}
      alt={props.attachment.filename}
      class="size-16 rounded-md border border-border-strong object-cover transition-colors hover:border-ring"
      onClick={() => props.onOpen()}
    />
  </Show>
)

export const PromptImageAttachments: Component<PromptImageAttachmentsProps> = (props) => (
  <Show when={props.attachments.length > 0}>
    <div class="flex flex-wrap gap-2 px-3 pt-3">
      <For each={props.attachments}>
        {(attachment) => (
          <div class="group relative">
            <Thumbnail attachment={attachment} onOpen={() => props.onOpen(attachment)} />
            <button
              type="button"
              aria-label={props.removeLabel}
              class="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border border-border-strong bg-popover opacity-0 transition-opacity group-hover:opacity-100 hover:bg-raised-hover"
              onClick={() => props.onRemove(attachment.id)}
            >
              <Icon name="close" class="size-3 text-muted-foreground" />
            </button>
            <div class="absolute inset-x-0 bottom-0 rounded-b-md bg-inverse/60 px-1 py-0.5">
              <span class="block truncate text-[10px] text-inverse-foreground">{attachment.filename}</span>
            </div>
          </div>
        )}
      </For>
    </div>
  </Show>
)
