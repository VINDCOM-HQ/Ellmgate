import { createSignal, onCleanup, onMount } from "solid-js"
import { paneRequestFrom, SESSION_PANE_EVENT, swapIntoPrimary, withPane, withoutPane } from "./pane-list"

export function createSecondaryPanes(input: { primary: () => string | undefined; show: (sessionId: string) => void }) {
  const [panes, setPanes] = createSignal<readonly string[]>([])

  const open = (sessionId: string) => setPanes((list) => withPane(list, sessionId, input.primary()))
  const close = (sessionId: string) => setPanes((list) => withoutPane(list, sessionId))
  const promote = (sessionId: string) => {
    setPanes((list) => swapIntoPrimary(list, sessionId, input.primary()))
    input.show(sessionId)
  }

  onMount(() => {
    const onRequest = (event: Event) => {
      const requested = paneRequestFrom(event)
      if (requested) open(requested)
    }
    window.addEventListener(SESSION_PANE_EVENT, onRequest)
    onCleanup(() => window.removeEventListener(SESSION_PANE_EVENT, onRequest))
  })

  return { panes, open, close, promote }
}
