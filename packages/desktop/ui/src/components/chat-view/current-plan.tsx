import { createEffect, createMemo, For, on, onCleanup, Show } from "solid-js"
import type { PlanItem } from "@ellmgate-ai/sdk"
import { Icon, type IconName } from "@ellmgate-ai/ui/display/icon"
import { useConversations } from "@/context/conversation/conversation-store"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useEngineClient } from "@/context/engine/engine-client"
import { useLocale } from "@/context/locale/locale"

const statusIcon: Record<PlanItem["status"], IconName> = {
  pending: "dash",
  in_progress: "refresh",
  completed: "check",
  cancelled: "close",
}

export function CurrentPlan(props: { sessionId: string }) {
  const chats = useConversations()
  const engine = useEngineClient()
  const directory = useDirectoryClient()
  const { t, locale } = useLocale()
  const items = () => chats.data.todo[props.sessionId] ?? []
  const done = createMemo(() => items().filter((item) => item.status === "completed").length)
  const format = createMemo(() => new Intl.NumberFormat(locale()))

  const load = () => void chats.session.todo(props.sessionId).catch(() => undefined)
  createEffect(on(() => [directory.directory, props.sessionId], load))
  onCleanup(engine.reconnected.on(load))

  return (
    <Show when={items().length > 0}>
      <details data-slot="current-plan" class="group mb-2 rounded-md border border-border bg-card">
        <summary class="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <Icon name="checklist" size="sm" class="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 font-medium">{t("kit.tool.name.todos")}</span>
          <span class="shrink-0 text-muted-foreground tabular-nums">
            {format().format(done())}/{format().format(items().length)}
          </span>
          <Icon name="chevron-down" size="sm" class="shrink-0 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
        </summary>
        <ul class="max-h-40 space-y-2 overflow-y-auto border-t border-border px-3 py-2 text-sm">
          <For each={items()}>
            {(item) => (
              <li class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                <Icon
                  name={statusIcon[item.status]}
                  size="sm"
                  class="self-start shrink-0 text-muted-foreground"
                  classList={{ "text-info": item.status === "in_progress", "text-success": item.status === "completed" }}
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 break-words">{item.content}</span>
                <span
                  class="text-xs text-muted-foreground"
                  classList={{ "font-medium text-info": item.status === "in_progress" }}
                >
                  {t(`chat.plan.${item.status}`)}
                </span>
              </li>
            )}
          </For>
        </ul>
      </details>
    </Show>
  )
}
