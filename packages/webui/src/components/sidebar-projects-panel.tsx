import { For, Show, createSignal } from "solid-js"
import type { PersonaProject } from "@/hooks/use-persona-projects"
import type { PersonaProjectSectionLabels } from "@/utils/persona-project-section"
import { SolarTrashBin2 } from "@/components/solar-linear-icons"

export function SidebarProjectsPanel(props: {
  labels: () => PersonaProjectSectionLabels
  projects: () => PersonaProject[]
  onAdd: (name: string) => void
  onRemove: (id: string) => void
  outerRole?: "tabpanel" | "region"
  disabled?: boolean
}) {
  const outerRole = () => props.outerRole ?? "tabpanel"
  const [draft, setDraft] = createSignal("")

  function submit() {
    const name = draft().trim()
    if (!name || props.disabled) return
    props.onAdd(name)
    setDraft("")
  }

  return (
    <div class="flex min-h-0 flex-1 flex-col gap-2 p-1" role={outerRole()} aria-label={props.labels().title}>
      <div class="flex min-w-0 flex-col gap-1.5">
        <label class="sr-only" for="webui-new-persona-project-input">
          {props.labels().newItemLabel}
        </label>
        <div class="flex min-w-0 gap-1">
          <input
            id="webui-new-persona-project-input"
            type="text"
            maxLength={120}
            placeholder={props.labels().newItemLabel}
            class="min-w-0 flex-1 rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-1.5 type-body-sm text-foreground placeholder:text-subtle-foreground focus:outline-none focus:ring-1 focus:ring-border disabled:cursor-not-allowed disabled:opacity-50"
            value={draft()}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                submit()
              }
            }}
            disabled={props.disabled}
            autocomplete="off"
          />
          <button
            type="button"
            class="shrink-0 rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-1.5 text-11-medium text-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
            disabled={props.disabled || draft().trim().length === 0}
            onClick={() => submit()}
          >
            Add
          </button>
        </div>
        <p class="text-11-regular leading-relaxed text-subtle-foreground">{props.labels().emptyHint}</p>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <Show
          when={(props.projects()?.length ?? 0) > 0}
          fallback={<p class="py-2 type-body-sm text-subtle-foreground">No items yet</p>}
        >
          <ul class="flex flex-col gap-0.5" role="list">
            <For each={props.projects()}>
              {(p) => (
                <li class="group flex w-full min-w-0 items-center gap-0.5 rounded-lg py-0.5 pl-1 pr-0.5">
                  <span class="block min-w-0 flex-1 truncate px-2 py-2 text-left type-body-sm text-muted-foreground">
                    {p.name}
                  </span>
                  <button
                    type="button"
                    class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-medium)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={`Remove ${p.name}`}
                    disabled={props.disabled}
                    onClick={() => props.onRemove(p.id)}
                  >
                    <SolarTrashBin2 class="h-4 w-4" />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  )
}
