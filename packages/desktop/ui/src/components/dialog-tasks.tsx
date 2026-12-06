import { For, Show, createMemo, type Component } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Dialog } from "@ellmgate-ai/ui/overlays/dialog"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useLocale } from "@/context/locale/locale"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import {
  childSessions,
  compactCount,
  compactDuration,
  summarizeChild,
  type ChildSummary,
} from "@/components/session-tasks/child-stats"

function TaskEntry(props: { task: ChildSummary; onOpen: () => void }) {
  const { t } = useLocale()
  const task = () => props.task
  return (
    <button
      type="button"
      class="flex flex-col gap-1 p-2 rounded text-left hover:bg-hover"
      onClick={() => props.onOpen()}
    >
      <div class="flex items-center gap-2 min-w-0">
        <span class="size-2 rounded-full" classList={{ "bg-warning": task().busy, "bg-success": !task().busy }} />
        <span class="flex-1 truncate type-body text-foreground">{task().title}</span>
      </div>
      <div class="flex flex-wrap gap-3 pl-4 type-body-sm text-muted-foreground">
        <span>{t(task().busy ? "subtasks.running" : "subtasks.done")}</span>
        <Show when={task().toolCalls > 0}>
          <span>{task().toolCalls} tools</span>
        </Show>
        <Show when={task().inputTokens + task().outputTokens > 0}>
          <span>
            {compactCount(task().inputTokens)}↓ {compactCount(task().outputTokens)}↑
          </span>
        </Show>
        <Show when={task().duration > 0}>
          <span>{compactDuration(task().duration)}</span>
        </Show>
        <Show when={task().cost > 0}>
          <span>${task().cost.toFixed(4)}</span>
        </Show>
      </div>
    </button>
  )
}

export const DialogTasks: Component = () => {
  const chats = useConversations()
  const params = useParams()
  const dirClient = useDirectoryClient()
  const navigate = useNavigate()
  const toolCallsIn = (messageId: string) =>
    (chats.data.block[messageId] ?? []).filter((block) => block.type === "tool_call").length
  const dialog = useModalStack()
  const { t } = useLocale()

  const tasks = createMemo(() => {
    const current = chats.session.get(params.id ?? "")
    const parentId = current?.parentId ?? current?.id
    if (!parentId) return []
    return childSessions(chats.data.session, parentId).map((session) =>
      summarizeChild({
        session,
        messages: chats.data.message[session.id] ?? [],
        toolCallsIn,
        busy: chats.data.session_status?.[session.id]?.status !== "idle",
      }),
    )
  })

  const open = (task: ChildSummary) => {
    navigate(`/${params.dir ?? toBase64Url(dirClient.directory)}/session/${task.id}`)
    dialog.dismiss()
  }

  return (
    <Dialog title={t("subtasks.heading", { count: tasks().length })}>
      <div class="flex flex-col gap-2 min-w-[520px] max-h-[520px] p-3 overflow-auto">
        <Show
          when={tasks().length > 0}
          fallback={<p class="py-8 text-center type-body text-muted-foreground">{t("subtasks.none")}</p>}
        >
          <For each={tasks()}>{(task) => <TaskEntry task={task} onOpen={() => open(task)} />}</For>
        </Show>
      </div>
    </Dialog>
  )
}
