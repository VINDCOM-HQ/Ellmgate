import { createEffect, createMemo, on, onCleanup, For, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { DateTime } from "luxon"
import { useConversations } from "@/context/conversation/conversation-store"
import { useWorkbench } from "@/context/workbench/workbench"
import { useLocale } from "@/context/locale/locale"
import { Markdown } from "@ellmgate-ai/ui/files/markdown"
import type { MessageBlock, PromptMessage, SessionMessage, Timestamp } from "@ellmgate-ai/sdk"
import { getSessionContextMetrics } from "./session-context-metrics"
import {
  latestSystemPrompt,
  roleCounts,
  splitInputTokens,
  tallyCharacters,
  type BreakdownKey,
} from "./context-breakdown"
import { ContextRawMessages } from "./context-raw-messages"

type LayoutView = ReturnType<ReturnType<typeof useWorkbench>["view"]>
type SessionInfo = ReturnType<ReturnType<typeof useConversations>["session"]["get"]>

type ContextTabProps = {
  messages(): SessionMessage[]
  visibleUserMessages(): PromptMessage[]
  view(): LayoutView
  info(): SessionInfo
}

const SEGMENT_TINT: Record<BreakdownKey, string> = {
  system: "var(--info)",
  user: "var(--success)",
  assistant: "var(--code-property)",
  tool: "var(--warning)",
  other: "var(--code-comment)",
}

const EMPTY = "—"

type CopyKey = Parameters<ReturnType<typeof useLocale>["t"]>[0]

function useContextFormat() {
  const { locale } = useLocale()
  const currency = createMemo(() => new Intl.NumberFormat(locale(), { style: "currency", currency: "USD" }))
  const count = (value: number | null | undefined) => (value == null ? EMPTY : value.toLocaleString(locale()))
  return {
    count,
    share: (value: number | null | undefined) => (value == null ? EMPTY : `${count(value)}%`),
    money: (value: number) => currency().format(value),
    when: (stamp: Timestamp | undefined) =>
      stamp ? DateTime.fromISO(stamp).setLocale(locale()).toLocaleString(DateTime.DATETIME_MED) : EMPTY,
  }
}

function persistedScroll(view: () => LayoutView) {
  let host: HTMLDivElement | undefined
  let pendingFrame: number | undefined
  let latest: { x: number; y: number } | undefined

  const restore = () => {
    const saved = view()?.scroll("context")
    if (!host || !saved) return
    if (host.scrollTop !== saved.y) host.scrollTop = saved.y
    if (host.scrollLeft !== saved.x) host.scrollLeft = saved.x
  }

  const record = (el: HTMLDivElement) => {
    latest = { x: el.scrollLeft, y: el.scrollTop }
    if (pendingFrame !== undefined) return
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = undefined
      const next = latest
      latest = undefined
      if (next) view().setScroll("context", next)
    })
  }

  onCleanup(() => {
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame)
  })

  return {
    attach: (el: HTMLDivElement) => {
      host = el
      restore()
    },
    restore,
    record,
  }
}

export function ContextUsageTab(props: ContextTabProps) {
  const params = useParams()
  const format = useContextFormat()
  const chats = useConversations()
  const { t } = useLocale()
  const scroll = persistedScroll(props.view)
  const messageCount = () => props.messages().length

  const blocksOf = (messageId: string): MessageBlock[] => chats.data.block[messageId] ?? []
  const metrics = createMemo(() => getSessionContextMetrics(props.messages(), chats.data.provider))
  const usage = createMemo(() => metrics().context)
  const promptText = createMemo(() => latestSystemPrompt(props.visibleUserMessages()))

  const segments = createMemo(
    on(
      () => [usage()?.message.id, usage()?.input, messageCount(), promptText()],
      () => {
        const input = usage()?.input
        if (!input) return []
        const characters = tallyCharacters({ systemPrompt: promptText(), messages: props.messages(), blocksOf })
        return splitInputTokens(characters, input).map((segment) => ({
          ...segment,
          label: t(`usage.split.${segment.key}`),
          tint: SEGMENT_TINT[segment.key],
        }))
      },
    ),
  )

  const facts = createMemo(() => {
    const current = usage()
    const counts = roleCounts(props.messages())
    const entry = (key: CopyKey, value: string) => ({ label: t(key), value })
    return [
      entry("usage.fact.session", props.info()?.title ?? params.id ?? EMPTY),
      entry("usage.fact.messages", format.count(counts.all)),
      entry("usage.fact.provider", current?.providerLabel ?? EMPTY),
      entry("usage.fact.model", current?.modelLabel ?? EMPTY),
      entry("usage.fact.window", format.count(current?.limit)),
      entry("usage.fact.tokens", format.count(current?.total)),
      entry("usage.fact.used", format.share(current?.usage)),
      entry("usage.fact.input", format.count(current?.input)),
      entry("usage.fact.output", format.count(current?.output)),
      entry("usage.fact.reasoning", format.count(current?.reasoning)),
      entry("usage.fact.cache", `${format.count(current?.cacheRead)} / ${format.count(current?.cacheWrite)}`),
      entry("usage.fact.prompts", format.count(counts.user)),
      entry("usage.fact.replies", format.count(counts.assistant)),
      entry("usage.fact.cost", format.money(metrics().totalCost)),
      entry("usage.fact.started", format.when(props.info()?.createdAt)),
      entry("usage.fact.lastActive", format.when(current?.message.createdAt)),
    ]
  })

  createEffect(on(messageCount, () => requestAnimationFrame(scroll.restore), { defer: true }))

  const heading = (key: CopyKey) => <h3 class="type-body-sm text-muted-foreground">{t(key)}</h3>

  return (
    <div
      ref={scroll.attach}
      class="@container no-scrollbar h-full overflow-y-auto pb-10"
      onScroll={(event) => scroll.record(event.currentTarget)}
    >
      <div class="flex flex-col gap-10 px-6 pt-4">
        <dl class="grid grid-cols-1 gap-4 @[32rem]:grid-cols-2">
          <For each={facts()}>
            {(fact) => (
              <div class="grid gap-1">
                <dt class="type-body-sm text-muted-foreground">{fact.label}</dt>
                <dd class="type-label-sm text-foreground">{fact.value}</dd>
              </div>
            )}
          </For>
        </dl>

        <Show when={segments().length > 0}>
          <section class="flex flex-col gap-2">
            {heading("usage.splitHeading")}
            <div class="flex h-2 w-full overflow-hidden rounded-full bg-inset">
              <For each={segments()}>
                {(segment) => <span class="h-full" style={{ width: `${segment.width}%`, background: segment.tint }} />}
              </For>
            </div>
            <ul class="flex flex-wrap gap-x-3 gap-y-1 type-body-sm text-muted-foreground">
              <For each={segments()}>
                {(segment) => (
                  <li class="flex items-center gap-1">
                    <span class="size-2 rounded-sm" style={{ background: segment.tint }} />
                    <span>{segment.label}</span>
                    <span class="text-subtle-foreground">{segment.percent}</span>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>

        <Show when={promptText()}>
          {(text) => (
            <section class="flex flex-col gap-2">
              {heading("usage.systemPrompt")}
              <div class="rounded-md border border-border-strong bg-inset px-3 py-2">
                <Markdown text={text()} class="type-body-sm" />
              </div>
            </section>
          )}
        </Show>

        <section class="flex flex-col gap-2">
          {heading("usage.raw")}
          <ContextRawMessages
            messages={props.messages()}
            blocksOf={blocksOf}
            when={format.when}
            onRendered={() => requestAnimationFrame(scroll.restore)}
          />
        </section>
      </div>
    </div>
  )
}
