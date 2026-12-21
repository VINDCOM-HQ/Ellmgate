import { createMemo, createSignal, For, Show } from "solid-js"
import type { SessionUsage } from "@ellmgate-ai/sdk"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Popover } from "@ellmgate-ai/ui/overlays/popover"
import { costView, type CostView } from "./session-cost"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const TRIGGER_CLASS = "h-6 shrink-0 px-1.5 type-body-sm text-muted-foreground data-[expanded]:bg-raised-active"
const POPOVER_CLASS = "w-[260px] max-w-[calc(100vw-24px)]"

function CostDetails(props: { view: CostView; t: Translate }) {
  return (
    <div data-slot="session-cost-details" class="grid gap-2 type-body-sm">
      <dl class="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        <dt class="text-muted-foreground">{props.t("chat.cost.own")}</dt>
        <dd class="font-mono tabular-nums text-foreground">{props.view.own}</dd>
        <dt class="text-muted-foreground">{props.t("chat.cost.total")}</dt>
        <dd class="font-mono tabular-nums text-foreground">{props.view.total}</dd>
      </dl>
      <Show when={props.view.personas.length > 0}>
        <h4 class="border-t border-border pt-2 type-label text-muted-foreground">{props.t("chat.cost.byPersona")}</h4>
        <ul data-slot="session-cost-personas" class="grid gap-1">
          <For each={props.view.personas}>
            {(entry) => (
              <li class="flex items-center justify-between gap-3">
                <span class="truncate text-foreground">{entry.persona}</span>
                <span class="font-mono tabular-nums text-muted-foreground">{entry.cost}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  )
}

export function SessionCostButton(props: { usage: SessionUsage | undefined; t: Translate }) {
  const [open, setOpen] = createSignal(false)
  const view = createMemo(() => costView(props.usage))
  const summary = (current: CostView) =>
    current.withSubAgents
      ? props.t("chat.cost.summaryTree", { own: current.own, total: current.total })
      : props.t("chat.cost.summary", { own: current.own })
  return (
    <Show when={view()}>
      {(current) => (
        <Popover
          open={open()}
          onOpenChange={setOpen}
          anchorAs={Button}
          anchorProps={{
            type: "button",
            look: "quiet",
            class: TRIGGER_CLASS,
            "aria-label": props.t("chat.cost.open", { summary: summary(current()) }),
          }}
          anchor={<span class="font-mono tabular-nums">{summary(current())}</span>}
          title={props.t("chat.cost.title")}
          class={POPOVER_CLASS}
          gutter={6}
          placement="bottom-end"
        >
          <CostDetails view={current()} t={props.t} />
        </Popover>
      )}
    </Show>
  )
}
