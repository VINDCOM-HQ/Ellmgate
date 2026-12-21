import { createMemo, Show, type JSX } from "solid-js"
import { useConversations } from "@/context/conversation/conversation-store"
import { homeRelative } from "./session-status-path"

export function SessionStatusBar(props: { cost?: JSX.Element }): JSX.Element {
  const chats = useConversations()

  const directory = createMemo(() => homeRelative(chats.data.path?.workspacePath, chats.data.path?.homePath))
  const branch = createMemo(() => chats.data.repo?.branch)
  const project = createMemo(() => chats.project?.name)
  const sessionCount = createMemo(() => chats.data.session?.length ?? 0)

  return (
    <footer class="flex shrink-0 select-none items-center gap-3 border-t border-border-subtle bg-background px-3 py-1 text-xs text-subtle-foreground">
      <div class="flex min-w-0 items-center gap-1.5 truncate">
        <Show when={project()}>
          <span class="font-medium text-muted-foreground">{project()}</span>
          <span>·</span>
        </Show>
        <span class="truncate font-mono">{directory()}</span>
        <Show when={branch()}>
          <span>:</span>
          <span class="font-mono text-muted-foreground">{branch()}</span>
        </Show>
      </div>
      <span class="flex-1" />
      {props.cost}
      <Show when={sessionCount() > 0}>
        <span>{sessionCount()} sessions</span>
      </Show>
    </footer>
  )
}
