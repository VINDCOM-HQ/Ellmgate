import { Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { ChromiumPreviewHost, ChromiumPreviewInput } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"

const FRAME_INTERVAL = 60
const MAX_PENDING_INPUT = 32
const wheelDistance = (value: number) => Math.max(-2400, Math.min(2400, Math.round(value)))

function modifiers(event: MouseEvent | KeyboardEvent) {
  return (event.shiftKey ? 2 : 0) | (event.ctrlKey ? 4 : 0) | (event.altKey ? 8 : 0) |
    (event.metaKey ? 128 : 0) | ("buttons" in event
      ? ((event.buttons & 1) ? 16 : 0) | ((event.buttons & 4) ? 32 : 0) | ((event.buttons & 2) ? 64 : 0)
      : 0)
}

function point(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const normalized = (value: number, size: number) => Math.round(Math.max(0, Math.min(1, value / Math.max(1, size))) * 10_000)
  return { x: normalized(event.clientX - rect.left, rect.width), y: normalized(event.clientY - rect.top, rect.height), modifiers: modifiers(event) }
}

export function ChromiumSurface(props: {
  owner: string
  host: ChromiumPreviewHost
  visible: boolean
  onFailure: () => void
  onFrameReady: (ready: boolean) => void
}) {
  const { t } = useLocale()
  const [image, setImage] = createSignal("")
  let sequence = 0
  let input!: HTMLTextAreaElement
  const pending: ChromiumPreviewInput[] = []
  let sending = false
  let disposed = false
  let failed = false
  let composing = false
  let previousClick: { time: number; x: number; y: number; button: number; count: number } | undefined

  const fail = () => {
    if (disposed || failed) return
    failed = true
    pending.length = 0
    props.onFailure()
  }

  createEffect(() => {
    if (!props.visible) return
    let cancelled = false
    let timer = 0
    const draw = async () => {
      try {
        const update = await props.host.frame(props.owner, sequence)
        if (cancelled || failed) return
        if (update) {
          sequence = update.sequence
          setImage(update.image)
          props.onFrameReady(true)
        }
        timer = window.setTimeout(draw, FRAME_INTERVAL)
      } catch {
        if (!cancelled) fail()
      }
    }
    void draw()
    onCleanup(() => {
      cancelled = true
      sequence = 0
      setImage("")
      props.onFrameReady(false)
      pending.length = 0
      window.clearTimeout(timer)
    })
  })

  const drain = async () => {
    if (sending) return
    sending = true
    try {
      while (!disposed && !failed && props.visible) {
        const next = pending.shift()
        if (!next) return
        await props.host.input(props.owner, next)
      }
    } catch {
      if (props.visible) fail()
    } finally {
      sending = false
    }
  }

  const send = (event: ChromiumPreviewInput) => {
    if (!props.visible || disposed || failed) return
    const tail = pending.at(-1)
    if (event.kind === "move" && tail?.kind === "move") {
      pending[pending.length - 1] = event
    } else if (event.kind === "wheel" && tail?.kind === "wheel" && event.modifiers === tail.modifiers) {
      pending[pending.length - 1] = { ...event, dx: wheelDistance(tail.dx + event.dx), dy: wheelDistance(tail.dy + event.dy) }
    } else if (pending.length < MAX_PENDING_INPUT) {
      pending.push(event)
    } else if (event.kind !== "move" && event.kind !== "wheel") {
      fail()
    }
    void drain()
  }

  const button = (event: PointerEvent, down: boolean) => {
    if (!event.isPrimary || event.button < 0 || event.button > 2) return
    const surface = event.currentTarget as HTMLDivElement
    const location = point(event)
    if (down) {
      const last = previousClick
      const repeated = last && event.timeStamp - last.time < 400 && event.button === last.button &&
        Math.abs(location.x - last.x) < 100 && Math.abs(location.y - last.y) < 100
      previousClick = { ...location, time: event.timeStamp, button: event.button, count: repeated ? (last.count % 3) + 1 : 1 }
      input.focus({ preventScroll: true })
      surface.setPointerCapture(event.pointerId)
    } else if (surface.hasPointerCapture(event.pointerId)) {
      surface.releasePointerCapture(event.pointerId)
    }
    send({ kind: "button", ...location, button: event.button, down, clicks: previousClick?.count ?? 1 })
  }

  const keys = (event: KeyboardEvent, down: boolean) => {
    if (event.isComposing || composing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") return
    if (event.key === "Escape") {
      if (down) {
        event.stopPropagation()
        input.blur()
      }
      return
    }
    const code = event.keyCode
    if (code > 0 && code < 255) send({ kind: "key", code, down, modifiers: modifiers(event) })
    if (([...event.key].length !== 1 && event.key !== "Dead") || event.ctrlKey || event.metaKey || event.altKey) event.preventDefault()
  }

  const commit = (text: string) => {
    const characters = [...text.slice(0, 16_384)]
    for (let offset = 0; offset < characters.length; offset += 1024) {
      const chunk = characters.slice(offset, offset + 1024).join("")
      send({ kind: "text", text: chunk })
    }
    input.value = ""
  }

  onCleanup(() => {
    disposed = true
    pending.length = 0
  })

  return (
    <div
      class="absolute inset-0 touch-none select-none focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring"
      data-slot="chromium-viewport"
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => button(event, true)}
      onPointerUp={(event) => button(event, false)}
      onPointerMove={(event) => send({ kind: "move", ...point(event) })}
      onPointerLeave={() => send({ kind: "leave" })}
      onPointerCancel={() => {
        send({ kind: "leave" })
        input.blur()
      }}
      onWheel={(event) => {
        event.preventDefault()
        const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 480 : 1
        send({ kind: "wheel", ...point(event), dx: -wheelDistance(event.deltaX * multiplier), dy: -wheelDistance(event.deltaY * multiplier) })
      }}
    >
      <Show when={image()} fallback={<p class="absolute inset-0 grid place-items-center type-body-sm text-muted-foreground">{t("sessionWorkspace.previewOpening")}</p>}>
        <img src={image()} draggable={false} alt="" class="pointer-events-none block size-full" />
      </Show>
      <textarea
        ref={input}
        aria-label={t("sessionWorkspace.browserViewport")}
        spellcheck={false}
        autocomplete="off"
        class="pointer-events-none absolute start-0 top-0 size-px resize-none opacity-0"
        onFocus={() => send({ kind: "focus", focused: true })}
        onBlur={() => send({ kind: "focus", focused: false })}
        onKeyDown={(event) => keys(event, true)}
        onKeyUp={(event) => keys(event, false)}
        onInput={(event) => {
          if (!composing && !event.isComposing && event.inputType !== "insertCompositionText"
            && event.inputType !== "insertFromComposition") commit(event.currentTarget.value)
        }}
        onPaste={(event) => {
          event.preventDefault()
          commit(event.clipboardData?.getData("text/plain") ?? "")
        }}
        onCompositionStart={() => { composing = true }}
        onCompositionEnd={(event) => {
          composing = false
          commit(event.data)
        }}
      />
    </div>
  )
}
