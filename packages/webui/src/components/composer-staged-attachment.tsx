import { Show, createSignal, onCleanup, onMount } from "solid-js"
import { inferMime } from "@/utils/prompt-attachments"

type Props = {
  file: File
  onRemove: () => void
}

function nonImageLabel(file: File): string {
  const mime = inferMime(file)
  if (mime === "application/pdf") return "PDF"
  if (mime === "text/plain") return "TXT"
  return "FILE"
}

const BOX = "relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-border bg-card"

export function ComposerStagedAttachment(props: Props) {
  const [previewUrl, setPreviewUrl] = createSignal<string | null>(null)

  onMount(() => {
    const mime = inferMime(props.file)
    if (mime.startsWith("image/")) {
      const u = URL.createObjectURL(props.file)
      setPreviewUrl(u)
      onCleanup(() => URL.revokeObjectURL(u))
    }
  })

  return (
    <div class="relative inline-flex shrink-0" title={props.file.name} aria-label={`Attachment: ${props.file.name}`}>
      <div class={BOX}>
        <Show
          when={previewUrl()}
          fallback={
            <div class="flex h-full w-full items-center justify-center text-11-medium uppercase tracking-wide text-subtle-foreground">
              {nonImageLabel(props.file)}
            </div>
          }
        >
          <img src={previewUrl()!} alt="" class="h-full w-full object-cover" draggable={false} />
        </Show>
      </div>
      <button
        type="button"
        class="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-background text-11-medium leading-none text-subtle-foreground shadow-sm transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground"
        aria-label={`Remove ${props.file.name}`}
        onClick={() => props.onRemove()}
      >
        ×
      </button>
    </div>
  )
}
