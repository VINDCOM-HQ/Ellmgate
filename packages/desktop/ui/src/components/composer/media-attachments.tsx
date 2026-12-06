import { For, Show, type Component } from "solid-js"
import type { MediaAttachmentPart } from "@/context/composer/draft-model"

type PromptMediaAttachmentsProps = {
  attachments: MediaAttachmentPart[]
  onRemove: (id: string) => void
  removeLabel: string
}

export const PromptMediaAttachments: Component<PromptMediaAttachmentsProps> = (props) => {
  return (
    <Show when={props.attachments.length > 0}>
      <div class="flex flex-wrap gap-2 px-3 pt-3">
        <For each={props.attachments}>
          {(attachment) => (
            <div class="group relative flex items-center gap-2 rounded-lg border border-border-strong bg-inset px-3 py-2">
              <MicIcon />
              <span class="max-w-[140px] truncate type-body-sm text-foreground">{attachment.filename}</span>
              <button
                type="button"
                onClick={() => props.onRemove(attachment.id)}
                class="ml-1 flex size-4 items-center justify-center rounded-full border border-border-strong bg-popover opacity-0 transition-opacity group-hover:opacity-100"
                aria-label={props.removeLabel}
              >
                <CloseIcon />
              </button>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

function MicIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      class="shrink-0 text-muted-foreground"
      aria-hidden="true"
    >
      <rect x="9" y="3" width="6" height="12" rx="3" stroke="currentColor" stroke-width="1.5" />
      <path d="M6 11a6 6 0 0 0 12 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <path d="M12 17v4M9 21h6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" class="text-muted-foreground" aria-hidden="true">
      <path d="M6 6l12 12M18 6l-12 12" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
    </svg>
  )
}
