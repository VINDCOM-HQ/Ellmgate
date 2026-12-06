import { Show, createMemo, type JSX } from "solid-js"
import { useParams } from "@solidjs/router"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { ProgressRing } from "@ellmgate-ai/ui/feedback/progress-ring"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useWorkbench } from "@/context/workbench/workbench"
import { useConversations } from "@/context/conversation/conversation-store"
import { useLocale } from "@/context/locale/locale"
import { getSessionContextMetrics } from "@/components/chat-view/session-context-metrics"

type UsageVariant = "button" | "indicator"

const CONTEXT_TAB = "context"

function UsageLine(props: { value: JSX.Element; label: string }) {
  return (
    <p class="flex items-center gap-2 text-inverse-foreground">
      <strong class="font-medium">{props.value}</strong>
      <span class="opacity-80">{props.label}</span>
    </p>
  )
}

export function ContextMeter(props: { variant?: UsageVariant }) {
  const params = useParams()
  const scope = createMemo(() => (params.id ? `${params.dir}/${params.id}` : `${params.dir}`))
  const chats = useConversations()
  const { locale, t } = useLocale()
  const bench = useWorkbench()
  const metrics = createMemo(() =>
    getSessionContextMetrics(params.id ? (chats.data.message[params.id] ?? []) : [], chats.data.provider),
  )
  const sessionTabs = createMemo(() => bench.tabs(scope))
  const sessionView = createMemo(() => bench.view(scope))
  const usage = createMemo(() => metrics().context)
  const spend = createMemo(() =>
    new Intl.NumberFormat(locale(), { style: "currency", currency: "USD" }).format(metrics().totalCost),
  )

  const revealContextTab = () => {
    if (!params.id) return
    const panel = sessionView().reviewPanel
    if (!panel.opened()) panel.open()
    const tree = bench.fileTree
    tree.open()
    tree.setTab("all")
    const tabs = sessionTabs()
    tabs.open(CONTEXT_TAB)
    tabs.setActive(CONTEXT_TAB)
  }

  const gauge = () => (
    <span class="flex items-center justify-center">
      <ProgressRing diameter={16} thickness={2} percent={usage()?.usage ?? 0} />
    </span>
  )

  const summary = (
    <div>
      <Show when={usage()}>
        {(current) => (
          <>
            <UsageLine value={current().total.toLocaleString(locale())} label={t("usage.meter.tokens")} />
            <UsageLine value={`${current().usage ?? 0}%`} label={t("usage.meter.used")} />
          </>
        )}
      </Show>
      <UsageLine value={spend()} label={t("usage.meter.cost")} />
    </div>
  )

  return (
    <Show when={params.id}>
      <Tooltip content={summary} placement="top">
        <Show
          when={props.variant === "indicator"}
          fallback={
            <Button
              type="button"
              look="quiet"
              class="size-6"
              aria-label={t("usage.meter.open")}
              onClick={revealContextTab}
            >
              {gauge()}
            </Button>
          }
        >
          {gauge()}
        </Show>
      </Tooltip>
    </Show>
  )
}
