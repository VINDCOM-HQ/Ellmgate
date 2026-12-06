import { createEffect, onCleanup, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useHost } from "@/context/host/host-bridge"
import { usePreferences } from "@/context/preferences/preferences"
import { createStoredState } from "@/utils/stored-state"
import { WhatsNewDialog, type Highlight } from "@/components/release-notes/whats-new"
import { bundledReleases, highlightsBetween } from "./changelog"

const DIALOG_DELAY_MS = 500

type ReleaseSpan = { current: string; previous: string }

function bundledHighlights(span: ReleaseSpan): Highlight[] {
  return highlightsBetween({ releases: bundledReleases(), ...span })
}

function useWhatsNewAnnouncer() {
  const [seen, setSeen, , seenLoaded] = createStoredState("highlights.v1", createStore<{ version?: string }>({}))
  const host = useHost()
  const prefs = usePreferences()
  const once = { done: false }
  const dialog = useModalStack()

  const recordVersion = (version: string) => setSeen("version", version)

  const presentLater = (version: string, highlights: Highlight[]) =>
    setTimeout(() => {
      recordVersion(version)
      dialog.open(() => <WhatsNewDialog highlights={highlights} />)
    }, DIALOG_DELAY_MS)

  const announce = (span: ReleaseSpan) => {
    const timer: { id?: ReturnType<typeof setTimeout> } = {}
    onCleanup(() => clearTimeout(timer.id))
    const found = bundledHighlights(span)
    if (found.length > 0) timer.id = presentLater(span.current, found)
    else recordVersion(span.current)
  }

  createEffect(() => {
    const current = host.version
    if (once.done || !current || !seenLoaded() || !prefs.ready()) return
    once.done = true
    const previous = seen.version
    if (previous === current) return
    if (!previous || !prefs.general.releaseNotes()) recordVersion(current)
    else announce({ current, previous })
  })
}

export function ReleaseHighlightsProvider(props: ParentProps) {
  useWhatsNewAnnouncer()
  return <>{props.children}</>
}
