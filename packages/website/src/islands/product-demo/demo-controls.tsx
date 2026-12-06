import { For } from "solid-js"
import type { DemoScenario, DemoSurface, DemoSurfaceId } from "@/data/product-demo-scenarios"

export const PANEL_ID = "pd-panel"

export function tabId(id: DemoSurfaceId): string {
  return `pd-tab-${id}`
}

function targetIndex(key: string, index: number, count: number): number | undefined {
  if (key === "ArrowRight" || key === "ArrowDown") return (index + 1) % count
  if (key === "ArrowLeft" || key === "ArrowUp") return (index - 1 + count) % count
  if (key === "Home") return 0
  if (key === "End") return count - 1
  return undefined
}

export function SurfaceTabs(props: {
  surfaces: readonly DemoSurface[]
  selected: DemoSurfaceId
  onSelect: (id: DemoSurfaceId) => void
}) {
  function onKeyDown(event: KeyboardEvent & { currentTarget: HTMLButtonElement }, index: number) {
    const target = targetIndex(event.key, index, props.surfaces.length)
    const next = target === undefined ? undefined : props.surfaces[target]
    if (target === undefined || !next) return
    event.preventDefault()
    props.onSelect(next.id)
    const tabs = event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabs?.[target]?.focus()
  }

  return (
    <div class="pd-tabs" role="tablist" aria-label="Ellmgate app">
      <For each={props.surfaces}>
        {(surface, index) => {
          const selected = () => surface.id === props.selected
          return (
            <button
              type="button"
              role="tab"
              id={tabId(surface.id)}
              aria-selected={selected()}
              aria-controls={PANEL_ID}
              tabindex={selected() ? 0 : -1}
              class={`pd-tab ${selected() ? "active" : ""}`}
              onClick={() => props.onSelect(surface.id)}
              onKeyDown={(event) => onKeyDown(event, index())}
            >
              <span>{surface.title}</span>
            </button>
          )
        }}
      </For>
    </div>
  )
}

export function ScenarioSteps(props: {
  scenarios: readonly DemoScenario[]
  current: number
  onSelect: (index: number) => void
}) {
  return (
    <div class="pd-steps" role="group" aria-label="Scenario">
      <For each={props.scenarios}>
        {(scenario, index) => (
          <button
            type="button"
            class={`pd-step ${index() === props.current ? "active" : ""}`}
            aria-pressed={index() === props.current}
            onClick={() => props.onSelect(index())}
          >
            <span class="pd-step-index" aria-hidden="true">
              {index() + 1}
            </span>
            <span>{scenario.title}</span>
          </button>
        )}
      </For>
    </div>
  )
}

export function PauseButton(props: { paused: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      class="pd-pause"
      aria-pressed={props.paused}
      disabled={props.disabled}
      onClick={() => props.onToggle()}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
        {props.paused ? <path d="M8 5v14l11-7z" /> : <path d="M7 5h4v14H7zM13 5h4v14h-4z" />}
      </svg>
      <span>{props.paused ? "Play" : "Pause"}</span>
    </button>
  )
}
