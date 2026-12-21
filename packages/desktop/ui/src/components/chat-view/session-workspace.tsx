import { For, Show, createEffect, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { modelFileInput } from "@ellmgate-ai/sdk/model-file-input"
import type { JSX } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { useHost, type ProjectPreviewBounds } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"
import { useComposerDraft } from "@/context/composer/composer-draft"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { appendTextToPrompt } from "@/components/composer/voice-transcript"
import { ChromiumSurface } from "./chromium-surface"
import { type BrowserAction, type BrowserRequest, previewAddress } from "./session-workspace-request"

export type WorkspaceView = "changes" | "browser" | "terminal"

const VIEWS = ["changes", "browser", "terminal"] as const
const GLYPHS = { changes: "file-diff", browser: "window-cursor", terminal: "code" } as const
const EMPTY_BOUNDS: ProjectPreviewBounds = { x: 0, y: 0, width: 0, height: 0 }

function viewLabel(t: ReturnType<typeof useLocale>["t"], view: WorkspaceView) {
  if (view === "changes") return t("changes.title")
  return t(`sessionWorkspace.${view}`)
}

export function WorkspaceTools(props: {
  selected?: WorkspaceView
  showChanges: boolean
  onToggle: (view: WorkspaceView) => void
}) {
  const { t } = useLocale()
  const views = () => props.showChanges ? VIEWS : VIEWS.slice(1)

  return (
    <div role="group" aria-label={t("sessionWorkspace.label")} class="flex shrink-0 items-center gap-0.5">
      <For each={views()}>
        {(view) => (
          <Tooltip content={viewLabel(t, view)} placement="bottom">
            <GlyphButton
              glyph={GLYPHS[view]}
              look="quiet"
              size="sm"
              class="size-7 rounded-md aria-pressed:bg-selected aria-pressed:text-link"
              id={`session-workspace-${view}`}
              aria-label={viewLabel(t, view)}
              aria-pressed={props.selected === view}
              onClick={() => props.onToggle(view)}
            />
          </Tooltip>
        )}
      </For>
    </div>
  )
}

export function WorkspacePane(props: {
  view?: WorkspaceView
  onClose: () => void
  children: JSX.Element
}) {
  const { t } = useLocale()
  const view = () => props.view
  const title = () => view() ? viewLabel(t, view()!) : undefined

  return (
    <aside
      aria-label={title()}
      class="min-h-0 min-w-0 flex-col overflow-hidden bg-card"
      classList={{
        hidden: !view(),
        flex: !!view(),
        "h-[clamp(12rem,38vh,26rem)] shrink-0 border-t border-border/60": view() === "terminal",
        "flex-1 md:flex-none md:w-[clamp(20rem,39%,50rem)] md:border-l md:border-border/60": !!view() && view() !== "terminal",
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || (event.target as Element).closest(".xterm")) return
        event.stopPropagation()
        props.onClose()
      }}
    >
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/55 px-3">
        <h2 class="type-label-sm text-foreground">{title()}</h2>
        <GlyphButton glyph="close-small" look="quiet" size="sm" aria-label={t("shared.btn.close")} onClick={props.onClose} />
      </header>
      <div class="flex min-h-0 flex-1 flex-col overflow-hidden">{props.children}</div>
    </aside>
  )
}

function measuredBounds(target: HTMLElement): ProjectPreviewBounds {
  const { left, top, right, bottom } = target.getBoundingClientRect()
  const scale = window.devicePixelRatio || 1
  const x = Math.round(Math.max(0, left) * scale)
  const y = Math.round(Math.max(0, top) * scale)
  return {
    x,
    y,
    width: Math.max(0, Math.round(Math.min(right, window.innerWidth) * scale) - x),
    height: Math.max(0, Math.round(Math.min(bottom, window.innerHeight) * scale) - y),
  }
}

export function BrowserPane(props: { sessionId: string; visible: boolean; request?: BrowserRequest }) {
  const { t } = useLocale()
  const preview = useHost().projectPreview
  const draft = useComposerDraft()
  const turnSetup = useTurnSetup()
  const acceptsImage = () => modelFileInput(turnSetup.model.current()?.capabilities).image
  const owner = `${props.sessionId}:${crypto.randomUUID()}`
  const [browser, setBrowser] = createStore({
    address: "",
    opened: "",
    renderer: "native" as "native" | "chromium",
    frameReady: false,
    pending: false,
    reading: undefined as BrowserAction | undefined,
    message: undefined as "previewInvalid" | "previewError" | "captureError" | "inspectError" | undefined,
  })
  const suggestedAddress = () => {
    const request = props.request
    return request && "address" in request && request.address !== browser.address ? request.address : undefined
  }
  const requestedAction = () => {
    const request = props.request
    return request && "action" in request ? request.action : undefined
  }
  let surface!: HTMLDivElement
  let mounted = true
  let frame = 0
  let previous = ""

  const syncBounds = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!preview || !browser.opened) return
      const bounds = props.visible && !document.hidden ? measuredBounds(surface) : EMPTY_BOUNDS
      const key = JSON.stringify(bounds)
      if (key === previous) return
      previous = key
      void preview.resize(owner, bounds).catch(() => {
        if (mounted && previous === key && props.visible) setBrowser("message", "previewError")
      })
    })
  }

  createEffect(() => {
    props.visible
    browser.opened
    syncBounds()
  })

  onMount(() => {
    const observer = new ResizeObserver(syncBounds)
    observer.observe(surface)
    observer.observe(document.documentElement)
    window.addEventListener("resize", syncBounds)
    window.addEventListener("scroll", syncBounds, true)
    document.addEventListener("visibilitychange", syncBounds)
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener("resize", syncBounds)
      window.removeEventListener("scroll", syncBounds, true)
      document.removeEventListener("visibilitychange", syncBounds)
    })
  })

  onCleanup(() => {
    mounted = false
    cancelAnimationFrame(frame)
    if (browser.pending || browser.opened) void preview?.close(owner).catch(() => {})
  })

  const load = async (event: SubmitEvent) => {
    event.preventDefault()
    if (!preview || browser.pending || browser.reading || !props.visible) return
    const address = browser.address.trim()
    const url = previewAddress(address.includes("://") ? address : "https://" + address)
    if (!url) {
      setBrowser("message", "previewInvalid")
      return
    }
    const bounds = measuredBounds(surface)
    if (bounds.width === 0 || bounds.height === 0) return
    setBrowser({ address: url, pending: true, frameReady: false, message: undefined })
    try {
      const renderer = await preview.open(url, owner, bounds)
      if (!mounted) return
      previous = ""
      setBrowser({ opened: url, renderer: renderer ?? "native" })
      syncBounds()
    } catch {
      if (!mounted) return
      setBrowser("opened", "")
      setBrowser("message", "previewError")
    } finally {
      if (mounted) setBrowser("pending", false)
    }
  }

  const chromium = () => browser.renderer === "chromium" ? preview?.chromium : undefined
  const canReadPage = () => !chromium() || browser.frameReady
  const openDevTools = async () => {
    const host = chromium()
    if (!host || !props.visible) return
    try {
      await host.devTools(owner)
    } catch {
      if (mounted && props.visible) setBrowser("message", "previewError")
    }
  }

  const addToChat = async (action: BrowserAction) => {
    if (!preview || !browser.opened || browser.pending || browser.reading || !props.visible || !canReadPage()) return
    const captured = draft.capture()
    const stillCurrent = () => mounted && props.visible && draft.capture() === captured
    setBrowser({ reading: action, message: undefined })
    try {
      if (action === "capture" && preview.capture && acceptsImage()) {
        const dataUrl = await preview.capture(owner)
        if (!stillCurrent() || !acceptsImage()) return
        captured.write([...captured.current(), {
          type: "image",
          id: crypto.randomUUID(),
          filename: "browser-screenshot.png",
          mime: "image/png",
          dataUrl,
        }], captured.cursor())
      } else if (action === "inspect" && preview.inspect) {
        const page = await preview.inspect(owner)
        if (!stillCurrent()) return
        const details = [
          "Browser page details",
          page.title && "Page title " + page.title,
          "Origin " + page.origin,
          "Document state " + page.readyState,
          page.status !== null && "HTTP status " + page.status,
          page.elapsedMs !== null && "Load time " + page.elapsedMs + " ms",
          "Resources observed " + page.resourceCount,
          "HTTP errors observed " + page.failedResources,
          page.text.trim() && "\nVisible page text follows\n" + page.text.trim(),
        ].filter(Boolean).join("\n")
        captured.write(appendTextToPrompt(captured.current(), details), captured.cursor())
      }
    } catch {
      if (stillCurrent()) setBrowser("message", action === "capture" ? "captureError" : "inspectError")
    } finally {
      if (mounted) setBrowser("reading", undefined)
    }
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <form class="flex shrink-0 items-center gap-1.5 border-b border-border/55 p-2" onSubmit={load} aria-busy={browser.pending}>
        <input
          aria-label={t("sessionWorkspace.address")}
          type="text"
          inputMode="url"
          autocomplete="off"
          spellcheck={false}
          class="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 type-body-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          placeholder="https://example.com"
          value={browser.address}
          onInput={(event) => {
            setBrowser({ address: event.currentTarget.value, message: undefined })
          }}
        />
        <Button type="submit" look="outlined" size="sm" disabled={!preview || !browser.address.trim() || browser.pending || !!browser.reading}>
          {t("sessionWorkspace.previewOpen")}
        </Button>
      </form>
      <Show when={suggestedAddress()}>{(suggestion) => (
        <div class="flex shrink-0 items-center gap-2 border-b border-border/55 px-3 py-2">
          <div class="min-w-0 flex-1">
            <p class="type-label-sm text-foreground">{t("sessionWorkspace.previewRequest")}</p>
            <p class="truncate font-mono type-body-sm text-muted-foreground" title={suggestion()}>{suggestion()}</p>
          </div>
          <Button type="button" look="quiet" size="sm" onClick={() => {
            setBrowser({ address: suggestion(), message: undefined })
          }}>{t("sessionWorkspace.useAddress")}</Button>
        </div>
      )}</Show>
      <Show when={requestedAction()}>{(action) => (
        <p class="shrink-0 border-b border-border/55 px-3 py-2 type-body-sm text-muted-foreground">
          {t(action() === "capture" ? "sessionWorkspace.captureRequested" : "sessionWorkspace.inspectRequested")}
        </p>
      )}</Show>
      <Show when={browser.opened && (preview?.capture || preview?.inspect || chromium())}>
        <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/55 px-2 py-1">
          <Show when={chromium()}>
            <Button type="button" look="quiet" size="sm"
              disabled={browser.pending || !!browser.reading}
              onClick={() => void openDevTools()}>
              {t("sessionWorkspace.devTools")}
            </Button>
          </Show>
          <Show when={preview?.capture}>
            <Button type="button" look="quiet" size="sm"
              disabled={browser.pending || !!browser.reading || !canReadPage() || !acceptsImage()}
              title={!acceptsImage() ? t("sessionWorkspace.captureNeedsImages") : undefined}
              onClick={() => void addToChat("capture")}>
              {t(browser.reading === "capture" ? "sessionWorkspace.capturing" : "sessionWorkspace.capture")}
            </Button>
          </Show>
          <Show when={preview?.inspect}>
            <Button type="button" look="quiet" size="sm"
              disabled={browser.pending || !!browser.reading || !canReadPage()}
              onClick={() => void addToChat("inspect")}>
              {t(browser.reading === "inspect" ? "sessionWorkspace.inspecting" : "sessionWorkspace.inspect")}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={browser.message}>{(key) => (
        <p role="status" class="shrink-0 border-b border-border/55 px-3 py-2 type-body-sm text-danger">
          {t(`sessionWorkspace.${key()}`)}
        </p>
      )}</Show>
      <div ref={surface} class="relative min-h-24 flex-1 bg-background" data-slot="project-preview">
        <Show when={browser.opened && !browser.pending ? chromium() : undefined} keyed>{(host) => (
          <ChromiumSurface owner={owner} host={host} visible={props.visible}
            onFrameReady={(ready) => setBrowser("frameReady", ready)}
            onFailure={() => {
              setBrowser({ opened: "", message: "previewError" })
              void preview?.close(owner).catch(() => {})
            }} />
        )}</Show>
        <Show when={!browser.opened}>
          <p class="absolute inset-0 grid place-items-center p-5 text-center type-body-sm text-muted-foreground">
            {t(preview ? browser.pending ? "sessionWorkspace.previewOpening" : "sessionWorkspace.previewHint"
              : "sessionWorkspace.previewUnavailable")}
          </p>
        </Show>
      </div>
    </div>
  )
}
