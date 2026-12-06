import { For, Show, createMemo, createSignal, onMount, onCleanup } from "solid-js"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { ChatTurn } from "@ellmgate-ai/ui/chat/turn"
import { useConversations } from "@/context/conversation/conversation-store"
import { useLocale } from "@/context/locale/locale"
import type { PromptMessage, SessionMessage } from "@ellmgate-ai/sdk"

interface ViewerPaneProps {
  sessionId: string
  onClose: () => void
  onPromote: () => void
}

export function ViewerPane(props: ViewerPaneProps) {
  const chats = useConversations()
  const i18n = useLocale()
  const [scrollRef, setScrollRef] = createSignal<HTMLDivElement>()
  const [autoScroll, setAutoScroll] = createSignal(true)

  const session = createMemo(() => chats.session.get(props.sessionId))
  const messages = createMemo(() => chats.data.message[props.sessionId] ?? [])
  const status = createMemo(() => chats.data.session_status?.[props.sessionId])
  const busy = createMemo(() => status()?.status === "busy")

  const userMessages = createMemo(() =>
    messages().filter((m: SessionMessage): m is PromptMessage & { role: "user" } => m.role === "user"),
  )

  let lastMsgCount = 0
  function scrollToBottom() {
    const el = scrollRef()
    if (!el) return
    el.scrollTop = el.scrollHeight
  }

  onMount(() => {
    scrollToBottom()
    lastMsgCount = messages().length

    const interval = setInterval(() => {
      if (!autoScroll()) return
      const count = messages().length
      if (count !== lastMsgCount) {
        lastMsgCount = count
        scrollToBottom()
      }
    }, 500)

    onCleanup(() => clearInterval(interval))
  })

  function handleScroll() {
    const el = scrollRef()
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 50
    setAutoScroll(nearBottom)
  }

  function handlePaneClick(e: MouseEvent) {
    if ((e.target as HTMLElement).closest("button, a")) return
    props.onPromote()
  }

  return (
    <aside
      class="flex-1 min-w-0 h-full flex flex-col bg-background border-l border-border/40 overflow-hidden"
      aria-label={i18n.t("sidePane.label")}
    >
      <header class="shrink-0 h-11 px-3 flex items-center justify-between gap-2 border-b border-border/40 bg-background">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <Show when={busy()} fallback={<span class="size-1.5 rounded-full bg-emerald-500 shrink-0" />}>
            <Spinner class="size-3 shrink-0" />
          </Show>
          <span class="type-label-sm text-foreground truncate">{session()?.title ?? i18n.t("sidePane.untitled")}</span>
        </div>
        <div class="flex items-center gap-0.5 shrink-0">
          <Tooltip content={i18n.t("sidePane.promote")} placement="bottom">
            <GlyphButton
              glyph="layout-left-partial"
              look="quiet"
              class="size-7"
              onClick={props.onPromote}
              aria-label={i18n.t("sidePane.promote")}
            />
          </Tooltip>
          <Tooltip content={i18n.t("shared.btn.close")} placement="bottom">
            <GlyphButton
              glyph="close-small"
              look="quiet"
              class="size-7"
              onClick={props.onClose}
              aria-label={i18n.t("shared.btn.close")}
            />
          </Tooltip>
        </div>
      </header>

      <div
        ref={setScrollRef}
        onScroll={handleScroll}
        onClick={handlePaneClick}
        class="flex-1 min-h-0 overflow-y-auto px-4 py-4 cursor-pointer"
      >
        <Show
          when={userMessages().length > 0}
          fallback={
            <div class="h-full flex flex-col items-center justify-center text-center gap-2 px-6">
              <span class="type-body-sm text-muted-foreground">{i18n.t("sidePane.noMessages")}</span>
            </div>
          }
        >
          <div class="flex flex-col gap-6 max-w-3xl mx-auto pointer-events-auto">
            <For each={userMessages()}>{(msg) => <ChatTurn sessionId={props.sessionId} turnId={msg.id} />}</For>
          </div>
        </Show>
      </div>

      <div class="shrink-0 px-3 py-1.5 type-body-sm text-muted-foreground border-t border-border/40 bg-card">
        {i18n.t("sidePane.promoteHint")}
      </div>
    </aside>
  )
}
