import type { Accessor } from "solid-js"
import { Show, createMemo } from "solid-js"
import { ProgressRing } from "@ellmgate-ai/ui/feedback/progress-ring"
import { contextUsagePercent, formatContextUsageLabel } from "@vindcom/platform-core/assistant/context-usage"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"

export type ComposerContextUsageProps = {
  promptTokens: Accessor<number>
  contextLimit: Accessor<number | undefined>
  disabled: Accessor<boolean>
  compacting: Accessor<boolean>
  onSummarize?: () => void
}

export function ComposerContextUsage(props: ComposerContextUsageProps) {
  const usagePercent = createMemo(() => {
    const limit = props.contextLimit()
    if (!limit) return null
    return contextUsagePercent(props.promptTokens(), limit)
  })

  const usageLabel = createMemo(() => {
    const limit = props.contextLimit()
    if (!limit) return "—"
    return formatContextUsageLabel(props.promptTokens(), limit)
  })

  const showWarning = createMemo(() => {
    const percent = usagePercent()
    return percent !== null && percent >= 75
  })

  const tooltip = createMemo(() => {
    const limit = props.contextLimit()
    if (!limit) return "Context window usage"
    return `${props.promptTokens().toLocaleString()} prompt tokens of ${limit.toLocaleString()} context window`
  })

  const showCluster = createMemo(() => props.contextLimit() !== undefined)

  return (
    <Show when={showCluster()}>
      <div
        class="webui-composer-context-usage webui-composer-pill webui-composer-pill--static flex min-h-[40px] shrink-0 items-center gap-2 pr-1"
        data-testid="composer-context-usage-cluster"
      >
        <WebuiMessageActionTooltip label={tooltip()} placement="top">
          <div
            class="webui-composer-context-usage__meter flex items-center gap-1.5"
            classList={{ "webui-composer-context-usage__meter--warning": showWarning() }}
            data-testid="composer-context-usage"
          >
            <ProgressRing diameter={16} thickness={2} percent={usagePercent() ?? 0} />
            <span class="webui-composer-context-usage__label text-11-medium text-subtle-foreground">
              {usageLabel()}
            </span>
          </div>
        </WebuiMessageActionTooltip>
        <Show when={props.onSummarize}>
          <WebuiMessageActionTooltip label="Keep the last four messages on this branch. Earlier messages are replaced by a summary, and their attachments and other branches from them are removed." placement="top">
            <button
              type="button"
              class="webui-composer-context-usage__summarize rounded-full border border-border px-2.5 py-1 text-11-medium text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              disabled={props.disabled() || props.compacting()}
              onClick={() => props.onSummarize?.()}
            >
              {props.compacting() ? "Summarizing…" : "Summarize"}
            </button>
          </WebuiMessageActionTooltip>
        </Show>
      </div>
    </Show>
  )
}
