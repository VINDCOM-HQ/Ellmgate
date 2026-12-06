import { For, Show } from "solid-js"

type PickableSession = { id: string; title?: string }

export function SessionPanePicker(props: {
  heading: string
  sessions: readonly PickableSession[]
  onPick: (sessionId: string) => void
}) {
  return (
    <div class="flex max-h-96 min-w-80 flex-col gap-2 overflow-y-auto p-3">
      <h2 class="px-2 pb-1 type-label-sm text-muted-foreground">{props.heading}</h2>
      <Show
        when={props.sessions.length > 0}
        fallback={<p class="px-2 py-4 text-center type-body-sm text-muted-foreground">No other sessions to open</p>}
      >
        <For each={props.sessions}>
          {(item) => (
            <button
              type="button"
              class="truncate rounded-md px-3 py-2 text-left type-body-sm text-foreground hover:bg-hover"
              onClick={() => props.onPick(item.id)}
            >
              {item.title || "Untitled session"}
            </button>
          )}
        </For>
      </Show>
    </div>
  )
}
