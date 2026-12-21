import { Show, For, createMemo } from "solid-js"
import type { ChatAgentsBinding } from "@/hooks/use-chat-agents"
import type { ChatAgentOption } from "@/types/agent-persona"
import { ComposerAgentIcon, ComposerPill, ComposerPillStatic } from "@/components/composer-pill"
import { ComposerDropdownHost } from "@/components/composer-dropdown-host"
import { ComposerThemedSelect, type ComposerThemedGroup } from "@/components/composer-themed-select"
import { AgentDot, agentHexColor } from "@ellmgate-ai/ui/display/agent-dot"

function AgentPickerInner(props: { agents: ChatAgentsBinding; variant: "default" | "composer" }) {
  const { resource, selection, updateSelection, labelForAgent } = props.agents
  const v = () => props.variant

  const list = () => {
    if (resource.state === "errored") return undefined
    return (resource.latest ?? resource()) as ChatAgentOption[] | undefined
  }

  const selectValue = createMemo(() => selection() ?? "")
  const selectedColor = createMemo(() => agentHexColor(list()?.find((a) => a.name === selection())?.color))

  const composerGroups = createMemo((): ComposerThemedGroup[] => {
    const L = list()
    if (!L?.length) return []
    return [
      {
        label: "",
        options: L.map((a) => ({ value: a.name, label: a.name, leading: () => <AgentDot color={a.color} /> })),
      },
    ]
  })

  const selectClassDefault =
    "min-w-0 max-w-full truncate rounded-lg border border-border bg-(--webui-input-bg) px-2 py-1.5 type-body-sm text-foreground focus:border-border-strong focus:outline-none focus:ring-1 focus:ring-[color:var(--webui-focus-ring)]"

  return (
    <>
      <Show when={resource.loading || resource.state === "unresolved"}>
        <Show
          when={v() === "composer"}
          fallback={
            <span class="rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-0.5 type-body-sm text-muted-foreground">
              Loading agents…
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerAgentIcon />} label="Agent" class="opacity-90" />
        </Show>
      </Show>
      <Show when={!resource.loading && !!resource.error}>
        <Show
          when={v() === "composer"}
          fallback={
            <span
              class="max-w-[min(220px,40vw)] truncate rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-1 type-body-sm text-muted-foreground"
              title={resource.error?.message}
            >
              Agents unavailable
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerAgentIcon />} label="Agent" title={resource.error?.message} />
        </Show>
      </Show>
      <Show when={!resource.loading && !resource.error && list() !== undefined && list()!.length === 0}>
        <Show
          when={v() === "composer"}
          fallback={
            <span class="rounded-lg border border-border bg-(--webui-surface-strong) px-2 py-0.5 type-body-sm text-muted-foreground">
              No agents
            </span>
          }
        >
          <ComposerPillStatic icon={<ComposerAgentIcon />} label="Agent" />
        </Show>
      </Show>
      <Show when={!resource.loading && !resource.error && (list()?.length ?? 0) > 0}>
        <Show
          when={v() === "composer"}
          fallback={
            <label class="flex min-w-0 max-w-[min(260px,45vw)] items-center gap-2">
              <span class="sr-only">Agent</span>
              <Show when={selectedColor()}>{(color) => <AgentDot color={color()} />}</Show>
              <select
                class={selectClassDefault}
                value={selectValue()}
                onInput={(e) => updateSelection(e.currentTarget.value || null)}
                onChange={(e) => updateSelection(e.currentTarget.value || null)}
                aria-label="Agent"
                title={labelForAgent(selection(), list())}
              >
                <For each={list()!}>
                  {(a) => (
                    <option value={a.name} title={a.description ? `${a.name} — ${a.description}` : a.name}>
                      {a.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
          }
        >
          <ComposerDropdownHost>
            <ComposerPill
              icon={<ComposerAgentIcon color={selectedColor()} />}
              label="Agent"
              title={labelForAgent(selection(), list())}
            >
              <ComposerThemedSelect
                value={selectValue()}
                onChange={(v) => updateSelection(v || null)}
                groups={composerGroups()}
                ariaLabel="Agent"
                hideSelectedLabel
              />
            </ComposerPill>
          </ComposerDropdownHost>
        </Show>
      </Show>
    </>
  )
}

export function AgentPicker(props: { agents: ChatAgentsBinding; variant?: "default" | "composer" }) {
  const variant = () => props.variant ?? "default"
  return <AgentPickerInner agents={props.agents} variant={variant()} />
}
