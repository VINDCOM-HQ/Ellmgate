import { Show, createEffect, createMemo, createSignal, on } from "solid-js"
import { useParams } from "@solidjs/router"
import { Popover } from "@ellmgate-ai/ui/overlays/popover"
import { ProgressRing } from "@ellmgate-ai/ui/feedback/progress-ring"
import { Button } from "@ellmgate-ai/ui/controls/button"
import type { SessionMessage } from "@ellmgate-ai/sdk"
import { useConversations } from "@/context/conversation/conversation-store"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { getSessionContextMetrics } from "@/components/chat-view/session-context-metrics"
import { latestSystemPrompt, splitInputTokens, tallyCharacters } from "@/components/chat-view/context-breakdown"
import { ContextUsagePanel } from "@/components/chat-view/context-usage-panel"

export const COMPACT_COMMAND = "chat:condense"

const TRIGGER_CLASS = "size-6 data-[expanded]:bg-raised-active"
const POPOVER_CLASS = "w-[300px] max-w-[calc(100vw-24px)] overflow-hidden [&_[data-slot=pop-body]]:p-0"

const NO_MESSAGES: SessionMessage[] = []

function useContextUsage(sessionId: () => string | undefined, open: () => boolean) {
  const chats = useConversations()
  const { locale } = useLocale()
  const messages = createMemo(() => {
    const id = sessionId()
    return id ? (chats.data.message[id] ?? NO_MESSAGES) : NO_MESSAGES
  })
  const metrics = createMemo(() => getSessionContextMetrics(messages(), chats.data.provider))
  const figures = createMemo(() => metrics().context)
  const segments = createMemo(() => {
    const current = figures()
    if (!current || !open()) return []
    const characters = tallyCharacters({
      systemPrompt: latestSystemPrompt(messages().filter((message) => message.role === "user")),
      messages: messages(),
      blocksOf: (messageId) => chats.data.block[messageId] ?? [],
    })
    return splitInputTokens(characters, current.total)
  })
  const cost = createMemo(() =>
    new Intl.NumberFormat(locale(), { style: "currency", currency: "USD" }).format(metrics().totalCost),
  )
  const count = (value: number) => value.toLocaleString(locale())
  return { figures, segments, cost, count }
}

export function ContextMeter() {
  const params = useParams()
  const { t } = useLocale()
  const actions = useActions()
  const [open, setOpen] = createSignal(false)
  const usage = useContextUsage(() => params.id, open)

  createEffect(on(() => params.id, () => setOpen(false), { defer: true }))

  const canCompact = () => {
    const option = actions.options.find((entry) => entry.id === COMPACT_COMMAND)
    return !!option && !option.disabled
  }

  const compact = () => {
    setOpen(false)
    actions.trigger(COMPACT_COMMAND)
  }

  return (
    <Show when={params.id}>
      <Popover
        open={open()}
        onOpenChange={setOpen}
        anchorAs={Button}
        anchorProps={{ type: "button", look: "quiet", class: TRIGGER_CLASS, "aria-label": t("usage.meter.open") }}
        anchor={
          <span class="flex items-center justify-center">
            <ProgressRing diameter={16} thickness={2} percent={usage.figures()?.usage ?? 0} />
          </span>
        }
        class={POPOVER_CLASS}
        gutter={6}
        placement="top-start"
      >
        <ContextUsagePanel
          figures={usage.figures()}
          segments={usage.segments()}
          cost={usage.cost()}
          canCompact={canCompact()}
          onCompact={compact}
          count={usage.count}
          t={t}
        />
      </Popover>
    </Show>
  )
}
