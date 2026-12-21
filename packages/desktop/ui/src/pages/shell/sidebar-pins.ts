import { createMemo, createResource, onCleanup, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { useEngineClient } from "@/context/engine/engine-client"
import { useEngineConnection } from "@/context/engine/engine-connection"
import { projectBucket } from "@/context/engine/engine-urls"
import type { LocalProject } from "@/context/workbench/workbench"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { projectChatPath } from "./helpers"
import { projectDirectories } from "./workspace-order"

type ChatPin = Pick<AgentSession, "id" | "workspacePath">
type Pins = { projects: string[]; chats: ChatPin[] }

const emptyPins = (): Pins => ({ projects: [], chats: [] })

export function pinnedFirst<T>(rows: readonly T[], pinned: (row: T) => boolean): T[] {
  return rows.toSorted((left, right) => Number(pinned(right)) - Number(pinned(left)))
}

export function withPinnedChats(chats: readonly AgentSession[], pins: readonly AgentSession[]): AgentSession[] {
  const ids = new Set(pins.map((chat) => chat.id))
  return [...pins, ...chats.filter((chat) => !ids.has(chat.id))]
}

export function createSidebarPins(projects: Accessor<LocalProject[]>) {
  const engine = useEngineClient()
  const connection = useEngineConnection()
  const [state, setState, , ready] = createStoredState(
    StoreScope.app("sidebar.pins"),
    createStore<{ servers: Record<string, Pins> }>({ servers: {} }),
  )
  const bucket = createMemo(() => projectBucket(connection.url))
  const current = createMemo(() => state.servers[bucket()] ?? emptyPins())
  const projectPinned = (directory: string) => current().projects.includes(projectChatPath(directory))
  const chatPinned = (session: ChatPin) => current().chats.some((pin) => pin.id === session.id)

  const update = (change: (pins: Pins) => Pins) => {
    if (!ready() || !bucket()) return
    setState("servers", bucket(), (pins) => change(pins ?? emptyPins()))
  }

  const toggleProject = (directory: string) => {
    const key = projectChatPath(directory)
    update((pins) => ({
      ...pins,
      projects: pins.projects.includes(key) ? pins.projects.filter((entry) => entry !== key) : [key, ...pins.projects],
    }))
  }

  const toggleChat = (session: ChatPin) => update((pins) => ({
    ...pins,
    chats: pins.chats.some(({ id }) => id === session.id)
      ? pins.chats.filter(({ id }) => id !== session.id)
      : [{ id: session.id, workspacePath: session.workspacePath }, ...pins.chats],
  }))

  const directories = createMemo(() => new Set(projects()
    .flatMap(({ worktree, sandboxPaths }) => projectDirectories(worktree, sandboxPaths))
    .map(projectChatPath)))
  const inOpenProject = ({ workspacePath }: ChatPin) => directories().has(projectChatPath(workspacePath))
  const eligible = createMemo(() => ready() && current().chats.filter(inOpenProject))

  let request: AbortController | undefined
  const [loaded, { mutate, refetch }] = createResource(eligible, async (pins) => {
    request?.abort()
    request = new AbortController()
    const { signal } = request
    const chats = await Promise.all(pins.map(async (pin) => {
      const response = await engine.forWorkspace(pin.workspacePath).getSession({ sessionId: pin.id }, { signal })
        .catch(() => undefined)
      const session = response?.data?.data
      return session?.id === pin.id && !session.parentId &&
        projectChatPath(session.workspacePath) === projectChatPath(pin.workspacePath) ? session : undefined
    }))
    return chats.filter((chat): chat is AgentSession => !!chat)
  })

  const pinnedChats = createMemo(() => (loaded.latest ?? []).filter((chat) => chatPinned(chat) && inOpenProject(chat)))

  const unsubscribe = engine.event.listen(({ details }) => {
    if (details.event !== "session.changed" && details.event !== "session.removed") return
    const session = details.data.session
    if (!chatPinned(session) || !inOpenProject(session)) return
    if (details.event === "session.removed") {
      update((pins) => ({ ...pins, chats: pins.chats.filter(({ id }) => id !== session.id) }))
      return
    }
    mutate((chats) => chats?.map((chat) => chat.id === session.id ? session : chat))
    void refetch()
  })
  const disconnect = engine.reconnected.on(() => void refetch())
  onCleanup(() => {
    request?.abort()
    unsubscribe()
    disconnect()
  })

  return { ready, projectPinned, chatPinned, toggleProject, toggleChat, pinnedChats }
}

export type SidebarPins = ReturnType<typeof createSidebarPins>
