import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import type { GatewayAttachment } from "@/api/gateway-client"
import { isInlineImage } from "./inline-image-mime"

type Props = {
  attachments: GatewayAttachment[]
  messageId: string
  load: (messageId: string, attachmentId: string) => Promise<Blob>
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function ImageThumb(props: { att: GatewayAttachment; load: () => Promise<Blob> }) {
  const [url, setUrl] = createSignal<string | null>(null)
  const [failed, setFailed] = createSignal(false)

  onMount(() => {
    let obj: string | null = null
    let revoked = false
    props
      .load()
      .then((blob) => {
        if (revoked) return
        if (!isInlineImage(blob.type)) {
          setFailed(true)
          return
        }
        obj = URL.createObjectURL(blob)
        setUrl(obj)
      })
      .catch(() => setFailed(true))
    onCleanup(() => {
      revoked = true
      if (obj) URL.revokeObjectURL(obj)
    })
  })

  return (
    <Show when={!failed()} fallback={<FileChip att={props.att} load={props.load} />}>
      <Show
        when={url()}
        fallback={
          <div class="flex h-24 w-32 items-center justify-center rounded-lg border border-border bg-white/[0.03] type-body-sm text-subtle-foreground">
            Loading…
          </div>
        }
      >
        <img
          src={url()!}
          alt={props.att.filename}
          onError={() => setFailed(true)}
          class="max-h-64 max-w-[18rem] rounded-lg border border-border object-contain"
        />
      </Show>
    </Show>
  )
}

function FileChip(props: { att: GatewayAttachment; load: () => Promise<Blob> }) {
  const [busy, setBusy] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  async function download() {
    if (busy()) return
    setBusy(true)
    setFailed(false)
    try {
      const blob = await props.load()
      const obj = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = obj
      a.download = props.att.filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(obj), 10_000)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      onClick={download}
      disabled={busy() || props.att.sealedContentUnavailable}
      class="inline-flex items-center gap-2 rounded-lg border border-border bg-white/[0.03] px-3 py-2 text-13-regular text-foreground hover:bg-white/[0.06] disabled:opacity-50"
      title={`Download ${props.att.filename}`}
    >
      <span aria-hidden="true">📎</span>
      <span class="max-w-[14rem] truncate">{props.att.filename}</span>
      <span class="type-body-sm text-subtle-foreground" role="status">
        {props.att.sealedContentUnavailable || failed() ? "Unavailable" : formatBytes(props.att.sizeBytes)}
      </span>
    </button>
  )
}

export function MessageAttachments(props: Props) {
  return (
    <div class="mt-2 flex flex-wrap justify-end gap-2">
      <For each={props.attachments}>
        {(att) => {
          const load = () => props.load(props.messageId, att.id)
          return (
            <Show
              when={!att.sealedContentUnavailable && isInlineImage(att.mime)}
              fallback={<FileChip att={att} load={load} />}
            >
              <ImageThumb att={att} load={load} />
            </Show>
          )
        }}
      </For>
    </div>
  )
}
