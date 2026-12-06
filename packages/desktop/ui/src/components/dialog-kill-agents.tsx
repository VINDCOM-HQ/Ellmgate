import { Component, createMemo, For, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { compareTimestamps } from "@ellmgate-ai/sdk"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useConversations } from "@/context/conversation/conversation-store"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useLocale } from "@/context/locale/locale"

interface RunningChild {
  id: string
  title: string
  status: string
}

export const DialogKillAgents: Component = () => {
  const params = useParams()
  const chats = useConversations()
  const dirClient = useDirectoryClient()
  const dialog = useModalStack()
  const i18n = useLocale()

  const sessionId = createMemo(() => params.id ?? "")
  const session = createMemo(() => chats.session.get(sessionId()))

  const running = createMemo<RunningChild[]>(() => {
    const parentId = session()?.parentId ?? session()?.id
    if (!parentId) return []
    return chats.data.session
      .filter((s) => {
        if (s.parentId !== parentId || s.id === parentId) return false
        const status = chats.data.session_status?.[s.id]
        return status?.status !== "idle"
      })
      .toSorted((a, b) => compareTimestamps(b.updatedAt, a.updatedAt))
      .map((s) => ({
        id: s.id,
        title: s.title,
        status: chats.data.session_status?.[s.id]?.status ?? "busy",
      }))
  })

  async function killOne(id: string) {
    try {
      await dirClient.client.cancelTurn({ sessionId: id })
      showToast({ title: i18n.t("agents.running.stopped"), tone: "success" })
    } catch {
      showToast({ title: i18n.t("agents.running.stopFailed"), tone: "error" })
    }
  }

  async function killAll() {
    const items = running()
    await Promise.all(items.map((c) => dirClient.client.cancelTurn({ sessionId: c.id }).catch(() => {})))
    showToast({
      title: i18n.t("agents.running.allStopped", { count: items.length }),
      tone: "success",
    })
    dialog.dismiss()
  }

  return (
    <Dialog title={i18n.t("agents.running.heading", { count: running().length })}>
      <div class="flex flex-col p-3 min-w-[480px] gap-2">
        <Show
          when={running().length > 0}
          fallback={<div class="text-muted-foreground type-body py-6 text-center">{i18n.t("agents.running.none")}</div>}
        >
          <Show when={running().length > 1}>
            <div class="flex justify-end pb-2">
              <Button look="filled" onClick={killAll}>
                {i18n.t("agents.running.stopAll")}
              </Button>
            </div>
          </Show>
          <For each={running()}>
            {(child) => (
              <div class="flex items-center gap-3 p-2 rounded hover:bg-hover">
                <span class="size-2 rounded-full bg-warning shrink-0" />
                <span class="flex-1 min-w-0 truncate type-body text-foreground">{child.title}</span>
                <span class="type-body-sm text-muted-foreground">{child.status}</span>
                <Button look="quiet" onClick={() => killOne(child.id)}>
                  {i18n.t("agents.running.stop")}
                </Button>
              </div>
            )}
          </For>
        </Show>
      </div>
    </Dialog>
  )
}
