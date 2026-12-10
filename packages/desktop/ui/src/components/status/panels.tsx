import { For, Show, type JSX, type ParentProps } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { mcpStateIcon, mcpStateTone, mcpToneClass } from "@/components/mcp/presentation"
import type { McpQuickRow } from "@/components/mcp/status-summary"

export function PanelFrame(props: ParentProps<{ footer?: JSX.Element; class?: string }>) {
  return (
    <div class="flex flex-col px-2 pb-2">
      <div class={`flex flex-col min-h-12 p-1.5 rounded-lg bg-raised ${props.class ?? ""}`}>{props.children}</div>
      {props.footer}
    </div>
  )
}

export function PanelEmpty(props: ParentProps) {
  return <div class="my-auto py-2 text-center type-body-sm text-muted-foreground">{props.children}</div>
}

export function McpPanelRows(props: { rows: readonly McpQuickRow[]; empty: string }) {
  return (
    <Show when={props.rows.length > 0} fallback={<PanelEmpty>{props.empty}</PanelEmpty>}>
      <For each={props.rows}>
        {(row) => (
          <div class="flex items-center gap-2 w-full h-8 py-1 pl-3 pr-2 rounded-md">
            <Icon
              name={mcpStateIcon(row.state)}
              size="sm"
              class={`shrink-0 ${mcpToneClass(mcpStateTone(row.state))}`}
            />
            <span class="flex-1 truncate type-body text-foreground">{row.name}</span>
          </div>
        )}
      </For>
    </Show>
  )
}
