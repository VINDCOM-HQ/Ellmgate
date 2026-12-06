import { For, Match, Show, Switch, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { usePreferences } from "@/context/preferences/preferences"
import { lastIndex, pageAt, pagerKey } from "@/components/release-notes/pager"

type Media = { type: "image" | "video"; src: string; alt?: string }

export type Highlight = { title: string; description: string; media?: Media }

function HighlightMedia(props: { media: Media; fallbackAlt: string }) {
  return (
    <div class="flex-1 min-w-0 overflow-hidden rounded-r-xl bg-inset">
      <Switch>
        <Match when={props.media.type === "image"}>
          <img src={props.media.src} alt={props.media.alt ?? props.fallbackAlt} class="w-full h-full object-cover" />
        </Match>
        <Match when={props.media.type === "video"}>
          <video src={props.media.src} autoplay loop muted playsinline class="w-full h-full object-cover" />
        </Match>
      </Switch>
    </div>
  )
}

function PageDots(props: { count: number; current: number; onPick: (index: number) => void }) {
  return (
    <nav class="flex items-center gap-1.5 -my-2.5">
      <For each={Array.from({ length: props.count }, (_, index) => index)}>
        {(index) => {
          const active = () => index === props.current
          return (
            <button
              type="button"
              class="flex items-center h-6 p-0 border-none bg-transparent cursor-pointer transition-all duration-200"
              classList={{ "w-8": active(), "w-3": !active() }}
              onClick={() => props.onPick(index)}
            >
              <span
                class="block w-full h-0.5 rounded-[1px] transition-colors duration-200"
                classList={{ "bg-foreground": active(), "bg-subtle-foreground": !active() }}
              />
            </button>
          )
        }}
      </For>
    </nav>
  )
}

function PagerActions(props: { last: boolean; onNext: () => void; onDone: () => void; onOptOut: () => void }) {
  return (
    <div class="flex flex-col items-start gap-3">
      <Show
        when={props.last}
        fallback={
          <Button look="outlined" size="lg" onClick={props.onNext}>
            Next
          </Button>
        }
      >
        <Button look="filled" size="lg" onClick={props.onDone}>
          Get started
        </Button>
      </Show>
      <Button look="quiet" size="sm" onClick={props.onOptOut}>
        Stop showing release notes
      </Button>
    </div>
  )
}

export function WhatsNewDialog(props: { highlights: Highlight[] }) {
  const prefs = usePreferences()
  const [page, setPage] = createSignal(0)
  const dialog = useModalStack()
  const anchor: { element?: HTMLDivElement } = {}

  const count = () => props.highlights.length
  const shown = () => pageAt(props.highlights, page())
  const close = () => dialog.dismiss()

  const disableAndClose = () => {
    prefs.general.setReleaseNotes(false)
    close()
  }

  const onKey = (event: KeyboardEvent) => {
    const result = pagerKey(event.key, page(), count())
    if (result.kind === "ignore") return
    event.preventDefault()
    if (result.kind === "close") close()
    else setPage(result.index)
  }

  onMount(() => document.addEventListener("keydown", onKey))
  onCleanup(() => document.removeEventListener("keydown", onKey))

  createEffect(() => {
    page()
    anchor.element?.focus()
  })

  return (
    <Dialog
      size="lg"
      fit
      class="-mt-20 w-[min(720px,calc(100vw-40px))] h-[min(400px,calc(100vh-40px))] min-h-0 overflow-hidden"
    >
      <div ref={anchor.element} tabindex="0" class="absolute opacity-0 pointer-events-none" />
      <section class="flex min-h-0 min-w-0 flex-1">
        <article class="flex min-w-0 flex-1 flex-col p-8">
          <header class="flex flex-col gap-2 pt-22">
            <h1 class="type-title text-foreground">{shown()?.title ?? ""}</h1>
            <p class="type-body text-foreground">{shown()?.description ?? ""}</p>
          </header>
          <div class="flex-1" />
          <footer class="flex flex-col gap-12">
            <PagerActions
              last={page() >= lastIndex(count())}
              onNext={() => setPage(page() + 1)}
              onDone={close}
              onOptOut={disableAndClose}
            />
            <Show when={count() > 1}>
              <PageDots count={count()} current={page()} onPick={setPage} />
            </Show>
          </footer>
        </article>
        <Show when={shown()?.media}>
          {(media) => <HighlightMedia media={media()} fallbackAlt={shown()?.title ?? "Release preview"} />}
        </Show>
      </section>
    </Dialog>
  )
}
