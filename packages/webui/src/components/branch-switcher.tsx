import { Show } from "solid-js"

export function BranchSwitcher(props: {
  nav: () => { index: number; count: number } | null
  onSelect: (dir: -1 | 1) => void
  disabled?: () => boolean
}) {
  const btn =
    "flex h-5 w-5 items-center justify-center rounded text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
  return (
    <Show when={props.nav()}>
      {(nav) => (
        <div
          class="flex items-center gap-0.5 text-11-regular text-subtle-foreground select-none"
          role="group"
          aria-label="Message versions"
        >
          <button
            type="button"
            class={btn}
            aria-label="Previous version"
            disabled={props.disabled?.() || nav().index <= 0}
            onClick={() => props.onSelect(-1)}
          >
            ‹
          </button>
          <span class="tabular-nums" aria-live="polite">
            {nav().index + 1}/{nav().count}
          </span>
          <button
            type="button"
            class={btn}
            aria-label="Next version"
            disabled={props.disabled?.() || nav().index >= nav().count - 1}
            onClick={() => props.onSelect(1)}
          >
            ›
          </button>
        </div>
      )}
    </Show>
  )
}
