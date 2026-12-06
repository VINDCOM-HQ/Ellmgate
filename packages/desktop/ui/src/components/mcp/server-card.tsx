import { For, Show, type JSX } from "solid-js"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { useLocale } from "@/context/locale/locale"
import { mcpToneClass, type McpServerRowView, type McpToolView } from "./presentation"

function ToolLine(props: { tool: McpToolView }) {
  const i18n = useLocale()
  return (
    <div class="flex items-center gap-2">
      <span class="truncate type-body-sm text-foreground">{props.tool.shortName}</span>
      <span class={`shrink-0 type-body-sm ${mcpToneClass(props.tool.severityTone)}`}>
        {i18n.t(props.tool.severityLabelKey)}
      </span>
      <Show when={props.tool.gate === "human"}>
        <span class="shrink-0 type-body-sm text-warning">{i18n.t("mcpPanel.gate.human")}</span>
      </Show>
    </div>
  )
}

export function toolMeasure(row: McpServerRowView, t: ReturnType<typeof useLocale>["t"]) {
  const tools =
    row.toolCount === 0
      ? t("mcpPanel.tools.none")
      : row.toolCount === 1
        ? t("mcpPanel.tools.one")
        : t("mcpPanel.tools.many", { count: row.toolCount })
  return row.gate === "human" ? `${tools} · ${t("mcpPanel.gate.human")}` : tools
}

export function ServerCard(props: {
  row: McpServerRowView
  expanded: boolean
  onExpand: () => void
  signInControls: JSX.Element
}) {
  const i18n = useLocale()
  const tone = () => mcpToneClass(props.row.tone)
  return (
    <article class="flex flex-col gap-2 p-3 rounded-lg bg-inset">
      <div class="flex items-center gap-2">
        <Icon name={props.row.icon} size="sm" class={`shrink-0 ${tone()}`} />
        <span class="truncate type-label text-foreground">{props.row.name}</span>
        <span class={`shrink-0 type-body-sm ${tone()}`}>{i18n.t(props.row.labelKey)}</span>
        <span class="flex-1" />
        <span class="shrink-0 type-body-sm text-muted-foreground">{toolMeasure(props.row, i18n.t)}</span>
      </div>
      <p class="type-body-sm text-muted-foreground">{i18n.t(props.row.hintKey)}</p>
      <Show when={props.row.detail}>
        {(detail) => <p class="break-words type-body-sm text-muted-foreground">{detail()}</p>}
      </Show>
      <Show when={props.row.pendingLabels.length > 0}>
        <p class="break-words type-body-sm text-muted-foreground">
          {props.row.pendingLabels.map((label) => i18n.t(label.key, label.params)).join(" · ")}
        </p>
      </Show>
      <Show when={props.row.reportedStatus}>
        {(status) => (
          <p class="break-words type-body-sm text-muted-foreground">
            {i18n.t("mcpPanel.reportedStatus", { status: status() })}
          </p>
        )}
      </Show>
      {props.signInControls}
      <Show when={props.row.tools.length > 0}>
        <button
          type="button"
          class="flex items-center gap-1 self-start type-body-sm text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => props.onExpand()}
        >
          <Icon name={props.expanded ? "chevron-down" : "chevron-right"} size="sm" />
          {i18n.t(props.expanded ? "mcpPanel.tools.hide" : "mcpPanel.tools.show")}
        </button>
        <Show when={props.expanded}>
          <div class="flex flex-col gap-1 pl-5">
            <For each={props.row.tools}>{(tool) => <ToolLine tool={tool} />}</For>
          </div>
        </Show>
      </Show>
    </article>
  )
}
