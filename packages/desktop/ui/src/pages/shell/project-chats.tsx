import { A, useParams } from "@solidjs/router"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { GlyphButton } from "@ellmgate-ai/ui/controls/glyph-button"
import { Spinner } from "@ellmgate-ai/ui/feedback/spinner"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { Tooltip } from "@ellmgate-ai/ui/overlays/tooltip"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import { useEngineClient } from "@/context/engine/engine-client"
import { useLocale } from "@/context/locale/locale"
import { type LocalProject, useWorkbench } from "@/context/workbench/workbench"
import { displayName, projectChatPath } from "./helpers"
import { projectHref } from "./project-navigation"
import { projectDirectories } from "./workspace-order"
import { pinnedFirst, withPinnedChats, type SidebarPins } from "./sidebar-pins"
import { useSidebarRename } from "./sidebar-rename"
import { PinnedMark, SidebarRowMenu } from "./sidebar-row-menu"

type View = "open" | "archived"

type Filter = {
  readonly view: View
  readonly directories: ReadonlyMap<string, string>
}

type ChatPage = {
  readonly filter: Filter
  readonly chats: AgentSession[]
  readonly next?: string | null
}

type Props = {
  project: LocalProject
  pins: SidebarPins
  archiveSession: (session: AgentSession) => Promise<void>
}

export function ProjectChats(props: Props) {
  const { t } = useLocale()
  const engine = useEngineClient()
  const rename = useSidebarRename()
  const mobileSidebar = useWorkbench().mobileSidebar
  const route = useParams()
  const [view, setView] = createSignal<View>("open")
  const [busy, setBusy] = createSignal<string>()
  const [loadingMore, setLoadingMore] = createSignal(false)
  const directories = createMemo(() => {
    const indexed = new Map<string, string>()
    for (const directory of projectDirectories(props.project.worktree, props.project.sandboxPaths)) {
      const key = projectChatPath(directory)
      if (!indexed.has(key)) indexed.set(key, directory)
    }
    return indexed
  })
  const filter = createMemo<Filter>(() => ({ view: view(), directories: directories() }))
  const projectName = () => displayName(props.project)
  const matchesDirectory = (session: AgentSession, input: Filter) =>
    input.directories.has(projectChatPath(session.workspacePath))
  const matchesView = (session: AgentSession, input: Filter) =>
    Boolean(session.archivedAt) === (input.view === "archived")

  const filters: Partial<Record<View, HTMLButtonElement>> = {}
  let request: AbortController | undefined
  onCleanup(() => request?.abort())

  async function fetchChats(input: Filter, signal: AbortSignal, cursor?: string): Promise<ChatPage> {
    const client = engine.forWorkspace(props.project.worktree)
    const seen = new Set<string>()
    do {
      const { data: result } = await client.listSessions({ rootsOnly: true, cursor, limit: 50 }, { signal })
      if (!result) throw new Error("Missing chat page")
      const next = result.nextCursor
      const chats = result.data.filter((session) => matchesDirectory(session, input) && matchesView(session, input))
      if (chats.length || !next) {
        return { filter: input, chats, next }
      }
      if (seen.has(next)) throw new Error("Repeated chat page")
      seen.add(next)
      cursor = next
    } while (!signal.aborted)
    throw new Error("Chat list request cancelled")
  }

  const [page, { mutate, refetch }] = createResource(filter, (input) => {
    request?.abort()
    request = new AbortController()
    return fetchChats(input, request.signal)
  })
  const current = () => {
    if (page.state === "errored") return undefined
    const result = page.latest
    return result?.filter === filter() ? result : undefined
  }

  const visibleChats = createMemo(() => {
    const input = filter()
    const pinned = props.pins.pinnedChats().filter((chat) => matchesDirectory(chat, input) && matchesView(chat, input))
    return pinnedFirst(withPinnedChats(current()?.chats ?? [], pinned), props.pins.chatPinned)
  })

  async function loadMore() {
    const previous = current()
    const signal = request?.signal
    if (!previous?.next || !signal || loadingMore()) return
    setLoadingMore(true)
    try {
      const next = await fetchChats(previous.filter, signal, previous.next)
      if (signal.aborted || current() !== previous) return
      const ids = new Set(previous.chats.map((session) => session.id))
      mutate({ ...next, chats: [...previous.chats, ...next.chats.filter((session) => !ids.has(session.id))] })
    } catch {
      if (!signal.aborted) showToast({ title: t("projects.fail.sessions", { project: projectName() }) })
    } finally {
      setLoadingMore(false)
    }
  }

  async function setArchived(session: AgentSession, control: HTMLButtonElement) {
    if (busy()) return
    setBusy(session.id)
    try {
      if (session.archivedAt) {
        await engine.forWorkspace(session.workspacePath).updateSession({
          sessionId: session.id,
          updateSessionRequest: { archivedAt: null },
        })
      } else {
        await props.archiveSession(session)
      }
      if (document.activeElement === control) filters[view()]?.focus()
      const result = current()
      if (result) mutate({ ...result, chats: result.chats.filter((chat) => chat.id !== session.id) })
      void refetch()
    } catch {
      showToast({ title: t("shared.state.requestFailed") })
    } finally {
      setBusy(undefined)
    }
  }

  const unsubscribe = engine.event.listen(({ details }) => {
    if (
      details.event !== "session.opened" &&
      details.event !== "session.changed" &&
      details.event !== "session.removed"
    )
      return
    const session = details.data.session
    if (busy() === session.id || session.parentId || !matchesDirectory(session, filter())) return
    if (details.event === "session.changed") {
      const listed = current()?.chats.find((chat) => chat.id === session.id)
      if (!listed && !matchesView(session, filter())) return
    }
    void refetch()
  })
  const disconnect = engine.reconnected.on(() => void refetch())
  onCleanup(unsubscribe)
  onCleanup(disconnect)

  return (
    <section aria-label={projectName()} class="ms-5 me-1 mt-1 mb-2 flex flex-col gap-2 border-s border-border/60 ps-2 pe-1 py-1">
      <div class="grid grid-cols-2 gap-0.5 rounded-lg bg-inset p-0.5">
        <For each={["open", "archived"] as const}>
          {(option) => (
            <button
              ref={(element) => {
                filters[option] = element
              }}
              type="button"
              aria-pressed={view() === option}
              onClick={() => setView(option)}
              class="type-label-sm min-h-7 truncate rounded-md px-2 focus-visible:outline-2 focus-visible:outline-ring"
              classList={{
                "bg-selected text-link": view() === option,
                "text-muted-foreground hover:bg-hover hover:text-foreground": view() !== option,
              }}
            >
              {option === "open" ? t("projects.chats.open") : t("projects.chats.archived")}
            </button>
          )}
        </For>
      </div>
      <Show
        when={page.state !== "errored"}
        fallback={
          <div class="space-y-1.5 px-1 py-1.5">
            <p role="alert" class="type-body-sm text-muted-foreground">
              {t("projects.fail.sessions", { project: projectName() })}
            </p>
            <Button size="sm" look="quiet" onClick={() => void refetch()}>
              {t("shared.btn.retry")}
            </Button>
          </div>
        }
      >
        <Show
          when={current()}
          fallback={
            <div role="status" class="flex items-center gap-2 px-1 py-2 type-body-sm text-muted-foreground">
              <Spinner class="size-3" />
              {t("shared.state.loading")}
            </div>
          }
        >
          {(ready) => (
            <>
              <Show
                when={visibleChats().length > 0}
                fallback={
                  <Show when={!ready().next}>
                    <p class="type-body-sm px-1 py-2 text-muted-foreground">
                      {t(view() === "open" ? "projects.chats.noOpen" : "projects.chats.noArchived")}
                    </p>
                  </Show>
                }
              >
                <ul class="flex flex-col gap-0.5">
                  <For each={visibleChats()}>
                    {(session) => {
                      const title = () => session.title || t("chats.untitled")
                      const directory = () =>
                        directories().get(projectChatPath(session.workspacePath)) ?? session.workspacePath
                      const label = () => (session.archivedAt ? t("projects.chats.restore") : t("shared.btn.archive"))
                      return (
                        <li class="group/chat flex min-h-8 min-w-0 items-center gap-1 rounded-md hover:bg-hover focus-within:bg-hover">
                          <A
                            href={projectHref(directory(), session.id)}
                            aria-label={title()}
                            aria-current={route.id === session.id ? "page" : undefined}
                            onClick={() => mobileSidebar.hide()}
                            class="min-w-0 flex-1 rounded-md px-2 py-1.5 focus-visible:outline-2 focus-visible:outline-ring"
                            classList={{
                              "text-link": route.id === session.id,
                              "text-foreground": route.id !== session.id,
                            }}
                            title={title()}
                          >
                                                        <span class="flex min-w-0 items-center gap-1">
                              <span class="type-body-sm min-w-0 truncate">{title()}</span>
                              <Show when={props.pins.chatPinned(session)}><PinnedMark /></Show>
                            </span>
                            <Show when={directory() !== props.project.worktree}>
                              <span class="type-label-sm block truncate text-muted-foreground">
                                {fileNameOf(session.workspacePath)}
                              </span>
                            </Show>
                          </A>
                          <Show
                            when={session.archivedAt}
                            fallback={
                              <Tooltip content={label()} placement="right">
                                <GlyphButton
                                  look="quiet"
                                  size="sm"
                                  glyph="archive"
                                  aria-label={label()}
                                  disabled={Boolean(busy())}
                                  onClick={(event) => void setArchived(session, event.currentTarget)}
                                  class="me-0.5 shrink-0 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/chat:opacity-100 group-focus-within/chat:opacity-100"
                                />
                              </Tooltip>
                            }
                          >
                            <Button
                              size="sm"
                              look="quiet"
                              class="me-0.5 shrink-0"
                              disabled={Boolean(busy())}
                              onClick={(event) => void setArchived(session, event.currentTarget)}
                            >
                              {label()}
                            </Button>
                          </Show>
                          <SidebarRowMenu
                            class="me-0.5 shrink-0 rounded-md"
                            items={[
                              {
                                label: t(props.pins.chatPinned(session) ? "shared.btn.unpin" : "shared.btn.pin"),
                                select: () => props.pins.toggleChat(session),
                                disabled: !props.pins.ready(),
                              },
                              { label: t("shared.btn.rename"), select: () => rename.chat(session) },
                            ]}
                          />
                        </li>
                      )
                    }}
                  </For>
                </ul>
              </Show>
              <Show when={ready().next}>
                <Button size="sm" look="quiet" disabled={loadingMore() || page.loading} onClick={() => void loadMore()}>
                  {t("projects.chats.more")}
                </Button>
              </Show>
            </>
          )}
        </Show>
      </Show>
    </section>
  )
}
