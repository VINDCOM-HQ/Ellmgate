import { For, Show } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { PanelFrame } from "@/components/status/panels"
import type { BreakdownKey, BreakdownSegment } from "./context-breakdown"

export type ContextUsageKey =
  | "usage.popover.heading"
  | "usage.popover.tokens"
  | "usage.popover.tokensOnly"
  | "usage.popover.percent"
  | "usage.popover.empty"
  | "usage.popover.compact"
  | "usage.splitHeading"
  | "usage.splitNote"
  | "usage.meter.cost"
  | "run.chat.compact.hint"
  | `usage.split.${BreakdownKey}`

export type ContextUsageTranslate = (key: ContextUsageKey, params?: Record<string, string>) => string

export type ContextUsageFigures = {
  total: number
  limit: number | undefined
  usage: number | null
}

export type ContextUsagePanelProps = {
  figures: ContextUsageFigures | undefined
  segments: readonly BreakdownSegment[]
  cost: string
  canCompact: boolean
  onCompact: () => void
  count: (value: number) => string
  t: ContextUsageTranslate
}

const SEGMENT_TINT: Record<BreakdownKey, string> = {
  system: "var(--info)",
  conversation: "var(--success)",
  tool: "var(--warning)",
  attachment: "var(--code-property)",
  other: "var(--code-comment)",
}

export const segmentFill = (segment: BreakdownSegment, figures: ContextUsageFigures) => {
  const base = figures.limit && figures.limit > 0 ? figures.limit : figures.total
  return base > 0 ? Math.min(100, (segment.tokens / base) * 100) : 0
}

export const tokensLine = (figures: ContextUsageFigures, count: (value: number) => string, t: ContextUsageTranslate) =>
  figures.limit
    ? t("usage.popover.tokens", { used: count(figures.total), limit: count(figures.limit) })
    : t("usage.popover.tokensOnly", { used: count(figures.total) })

function UsageFigures(props: {
  figures: ContextUsageFigures
  segments: readonly BreakdownSegment[]
  count: (value: number) => string
  t: ContextUsageTranslate
}) {
  return (
    <div class="flex flex-col gap-2 px-2 py-1.5">
      <p data-slot="context-usage-tokens" class="type-body text-foreground tabular-nums">
        {tokensLine(props.figures, props.count, props.t)}
      </p>
      <div data-slot="context-usage-bar" class="flex h-1.5 w-full overflow-hidden rounded-full bg-inset">
        <For each={props.segments}>
          {(segment) => (
            <span
              class="h-full"
              style={{ width: `${segmentFill(segment, props.figures)}%`, background: SEGMENT_TINT[segment.key] }}
            />
          )}
        </For>
      </div>
      <Show when={props.segments.length > 0}>
        <section class="flex flex-col gap-1 pt-1" aria-label={props.t("usage.splitHeading")}>
          <ul data-slot="context-usage-split" class="flex flex-col gap-1">
            <For each={props.segments}>
              {(segment) => (
                <li data-split={segment.key} class="flex items-center gap-2 type-body-sm">
                  <span class="size-2 shrink-0 rounded-sm" style={{ background: SEGMENT_TINT[segment.key] }} />
                  <span class="flex-1 truncate text-muted-foreground">{props.t(`usage.split.${segment.key}`)}</span>
                  <span class="text-subtle-foreground tabular-nums">{segment.percent}</span>
                </li>
              )}
            </For>
          </ul>
          <p class="type-body-sm text-subtle-foreground">{props.t("usage.splitNote")}</p>
        </section>
      </Show>
    </div>
  )
}

export function ContextUsagePanel(props: ContextUsagePanelProps) {
  const percent = () => props.figures?.usage
  return (
    <div data-slot="context-usage" class="flex flex-col">
      <header class="flex items-center justify-between gap-2 h-10 px-4 pt-1">
        <span class="type-label text-foreground">{props.t("usage.popover.heading")}</span>
        <Show when={percent() !== null && percent() !== undefined}>
          <span data-slot="context-usage-percent" class="type-body-sm text-muted-foreground tabular-nums">
            {props.t("usage.popover.percent", { percent: String(percent()) })}
          </span>
        </Show>
      </header>
      <PanelFrame
        footer={
          <div class="flex items-center justify-between gap-2 pt-2 pl-2">
            <span data-slot="context-usage-cost" class="type-body-sm text-muted-foreground tabular-nums">
              {props.t("usage.meter.cost")} {props.cost}
            </span>
            <Button
              type="button"
              size="sm"
              look="outlined"
              data-action="context-compact"
              title={props.t("run.chat.compact.hint")}
              disabled={!props.canCompact}
              onClick={() => props.onCompact()}
            >
              {props.t("usage.popover.compact")}
            </Button>
          </div>
        }
      >
        <Show
          when={props.figures}
          fallback={
            <p data-slot="context-usage-empty" class="my-auto px-2 py-2 type-body-sm text-muted-foreground">
              {props.t("usage.popover.empty")}
            </p>
          }
        >
          {(figures) => <UsageFigures figures={figures()} segments={props.segments} count={props.count} t={props.t} />}
        </Show>
      </PanelFrame>
    </div>
  )
}
