import { createMemo } from "solid-js"
import { produce, reconcile } from "solid-js/store"
import { withBackoff } from "@ellmgate-ai/util/backoff"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { type AgentSession, type MessageBlock, type ModelRef, type SessionMessage, timestampOf } from "@ellmgate-ai/sdk"
import { useWorkspaceStore } from "../workspace/workspace-store"
import { useDirectoryClient } from "../engine/directory-client"
import { insertSortedCopy, locateById } from "../workspace/store/sorted-slot"
import { newestFirst } from "../workspace/store/utils"
import { applyOptimisticAdd, applyOptimisticRemove, userMessageDraft, type OptimisticStore } from "./optimistic"
import { createInflight, historyKey, joinDirectoryPath } from "./history"
import { createMessageHistory, type LoadRequest } from "./message-history"

export { applyOptimisticAdd, applyOptimisticRemove } from "./optimistic"

type OptimisticTarget = { directory?: string }

function createConversations() {
  const workspaceStore = useWorkspaceStore()
  const dirClient = useDirectoryClient()
  const history = createMessageHistory()
  const shareSync = createInflight()
  const shareDiff = createInflight()
  const shareTodo = createInflight()

  type DirectoryStore = ReturnType<typeof workspaceStore.child>

  const active = createMemo(() => workspaceStore.child(dirClient.directory))
  const storeFor = (directory?: string): DirectoryStore =>
    !directory || directory === dirClient.directory ? active() : workspaceStore.child(directory)
  const scope = () => {
    const directory = dirClient.directory
    return { directory, client: dirClient.client, store: workspaceStore.child(directory) }
  }

  const findSession = (sessionId: string) => {
    const list = active()[0].session
    const hit = locateById(list, sessionId)
    return hit.found ? list[hit.index] : undefined
  }

  const editStore = (directory: string | undefined, change: (draft: OptimisticStore) => void) =>
    storeFor(directory)[1](produce((draft) => change(draft)))

  const upsertSession = ([state, setStore]: DirectoryStore, session: AgentSession) => {
    const hit = locateById(state.session, session.id)
    if (hit.found) setStore("session", hit.index, reconcile(session))
    else setStore("session", insertSortedCopy(state.session, session, newestFirst))
  }

  function syncSession(sessionId: string) {
    const { directory, client, store } = scope()
    const [state] = store
    const key = historyKey(directory, sessionId)
    const known = locateById(state.session, sessionId).found
    const hydrated = history.loaded(key)
    if (known && hydrated) return Promise.resolve()
    return shareSync(key, async () => {
      const fetchSession = async () => {
        if (known) return
        const response = await withBackoff(() => client.getSession({ sessionId }))
        if (response.data) upsertSession(store, response.data.data)
      }
      const fetchMessages = async () => {
        if (hydrated) return
        await history.load(transcriptRequest(sessionId))
      }
      await Promise.all([fetchSession(), fetchMessages()])
    })
  }

  function transcriptRequest(sessionId: string): LoadRequest {
    const { directory, client, store } = scope()
    const [state, setStore] = store
    return {
      key: historyKey(directory, sessionId),
      sessionId,
      setStore,
      fetch: (query) => client.listMessages(query),
      held: () => state.message[sessionId] ?? [],
    }
  }

  function loadOlderMessages(sessionId: string, onPrepend: LoadRequest["onPrepend"]) {
    return history.loadOlder({ ...transcriptRequest(sessionId), onPrepend })
  }

  function loadDiff(sessionId: string) {
    const { directory, client, store } = scope()
    const [state, setStore] = store
    if (state.session_diff[sessionId] !== undefined) return Promise.resolve()
    return shareDiff(historyKey(directory, sessionId), async () => {
      const response = await withBackoff(() => client.listSessionChanges({ sessionId }))
      setStore("session_diff", sessionId, reconcile(response.data?.data ?? [], { key: "path" }))
    })
  }

  function loadTodo(sessionId: string) {
    const { directory, client, store } = scope()
    const [state, setStore] = store
    if (state.todo[sessionId] !== undefined) return Promise.resolve()
    return shareTodo(historyKey(directory, sessionId), async () => {
      const response = await withBackoff(() => client.getSessionPlan({ sessionId }))
      setStore("todo", sessionId, reconcile(response.data?.data ?? [], { key: "id" }))
    })
  }

  async function growSessionList(count = 10) {
    const { client, store } = scope()
    const [state, setStore] = store
    setStore("limit", (limit) => limit + count)
    const response = await client.listSessions({ limit: state.limit })
    const sessions = (response.data?.data ?? [])
      .filter((session) => !!session?.id)
      .sort(newestFirst)
      .slice(0, state.limit)
    setStore("session", reconcile(sessions, { key: "id" }))
  }

  async function archive(sessionId: string) {
    const { client, store } = scope()
    await client.updateSession({ sessionId, updateSessionRequest: { archivedAt: timestampOf(Date.now()) } })
    store[1](
      produce((draft) => {
        const hit = locateById(draft.session, sessionId)
        if (hit.found) draft.session.splice(hit.index, 1)
      }),
    )
  }

  const optimistic = {
    add(input: OptimisticTarget & { sessionId: string; message: SessionMessage; blocks: MessageBlock[] }) {
      editStore(input.directory, (draft) => applyOptimisticAdd(draft, input))
    },
    remove(input: OptimisticTarget & { sessionId: string; messageId: string }) {
      editStore(input.directory, (draft) => applyOptimisticRemove(draft, input))
    },
  }

  return {
    get data() {
      return active()[0]
    },
    get set() {
      return active()[1]
    },
    get status() {
      return active()[0].status
    },
    get ready() {
      return active()[0].status !== "loading"
    },
    get project() {
      const projects = workspaceStore.data.project
      const hit = locateById(projects, active()[0].project)
      return hit.found ? projects[hit.index] : undefined
    },
    session: {
      get: findSession,
      optimistic,
      addOptimisticMessage(input: {
        sessionId: string
        messageId: string
        blocks: MessageBlock[]
        agent: string
        model: ModelRef
      }) {
        optimistic.add({ sessionId: input.sessionId, message: userMessageDraft(input), blocks: input.blocks })
      },
      sync: syncSession,
      diff: loadDiff,
      todo: loadTodo,
      history: {
        loading: (sessionId: string) => history.loading(historyKey(dirClient.directory, sessionId)),
        loadingOlder: (sessionId: string) => history.loadingOlder(historyKey(dirClient.directory, sessionId)),
        hasOlder: (sessionId: string) => history.hasOlder(historyKey(dirClient.directory, sessionId)),
        capped: (sessionId: string) => history.capped(historyKey(dirClient.directory, sessionId)),
        loadOlder: loadOlderMessages,
      },
      fetch: growSessionList,
      more: createMemo(() => active()[0].session.length >= active()[0].limit),
      archive,
    },
    absolute: (path: string) => joinDirectoryPath(active()[0].path.workspacePath, path),
    get directory() {
      return active()[0].path.workspacePath
    },
  }
}

export const { use: useConversations, Provider: ConversationsProvider } = defineScopedContext({
  label: "Conversations",
  build: createConversations,
})
