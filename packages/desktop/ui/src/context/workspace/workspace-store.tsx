import { connectEngine, type EngineApi, type EventFrame } from "@ellmgate-ai/sdk"
import { createStore, produce } from "solid-js/store"
import {
  createContext,
  createEffect,
  getOwner,
  onCleanup,
  onMount,
  Show,
  untrack,
  useContext,
  type ParentProps,
} from "solid-js"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import { useLocale } from "@/context/locale/locale"
import { onSessionRestored } from "@/utils/session-expiry"
import { announceProvisioningChanged } from "@/utils/provisioning-changed"
import { GLOBAL_CHANNEL, useEngineClient } from "../engine/engine-client"
import { createRefreshQueue } from "./store/queue"
import { createChildStoreManager } from "./store/child-store"
import { createSessionLoader } from "./store/session-loader"
import { applyDirectoryEvent, applyGlobalEvent } from "./store/event-reducer"
import { bootstrapDirectory, bootstrapGlobal } from "./store/bootstrap"
import { bindProjectCache, openProjectCache } from "./store/project-cache"
import { emptyPath, emptyProviders } from "./store/directory-state"
import type { GlobalState, ProjectMeta } from "./store/types"

const PERIODIC_REFRESH_MS = 60_000

type Client = EngineApi

type StoreStats = {
  activeDirectoryStores: number
  evictions: number
  loadSessionsFullFetchFallback: number
}

function publishStats(stats: StoreStats) {
  if (!import.meta.env.DEV) return
  Object.assign(globalThis, { __ELLMGATE_GLOBAL_SYNC_STATS: stats })
}

function createClientPool(baseUrl: string, fetcher: typeof fetch | undefined) {
  const pool = new Map<string, Client>()
  return {
    for(directory: string) {
      const known = pool.get(directory)
      if (known) return known
      const created = connectEngine({ baseUrl, fetch: fetcher, workspace: directory, throwOnError: true })
      pool.set(directory, created)
      return created
    },
    drop: (directory: string) => pool.delete(directory),
  }
}

function buildWorkspaceStore() {
  const engine = useEngineClient()
  const i18n = useLocale()
  const owner = getOwner()
  if (!owner) throw new Error("Global sync needs a reactive owner")

  const counters = { evictions: 0, fallbacks: 0 }
  const booting = new Map<string, Promise<void>>()
  const clients = createClientPool(engine.url, engine.fetch)
  const projects = openProjectCache()

  const [globalStore, setGlobalStore] = createStore<GlobalState>({
    ready: false,
    path: emptyPath(),
    project: projects.cache.value,
    provider: emptyProviders(),
    config: undefined,
    reload: undefined,
  })

  const report = () =>
    publishStats({
      activeDirectoryStores: directories.directories().length,
      evictions: counters.evictions,
      loadSessionsFullFetchFallback: counters.fallbacks,
    })

  const queue = createRefreshQueue({
    paused: () => untrack(() => globalStore.reload) !== undefined,
    bootstrap,
    bootstrapInstance,
    directories: () => directories.directories(),
  })

  const directories = createChildStoreManager({
    owner,
    onCountChanged: report,
    onEvicted: () => {
      counters.evictions += 1
      report()
    },
    isBusy: (directory) => booting.has(directory) || sessions.isLoading(directory),
    onBootstrap: (directory) => void bootstrapInstance(directory),
    onDispose: (directory) => {
      queue.clear(directory)
      sessions.forget(directory)
      clients.drop(directory)
    },
  })

  const sessions = createSessionLoader({
    open: (directory) => directories.child(directory, { bootstrap: false }),
    pin: directories.pin,
    unpin: directories.unpin,
    list: (query, directory) => clients.for(directory).listSessions(query),
    onFallback: () => {
      counters.fallbacks += 1
      report()
    },
    onFailure: (directory, error) => {
      console.error("Failed to load sessions", error)
      showToast({
        tone: "error",
        title: i18n.t("projects.fail.sessions", { project: fileNameOf(directory) }),
        description: requestErrorMessage(error, i18n.t("errors.unknown")),
      })
    },
  })

  bindProjectCache(projects, globalStore, setGlobalStore)

  createEffect(() => {
    if (globalStore.reload === "complete") {
      setGlobalStore("reload", undefined)
      queue.refresh()
    }
  })

  function bootstrapInstance(directory: string) {
    if (!directory) return Promise.resolve()
    const running = booting.get(directory)
    if (running) return running
    directories.pin(directory)
    const [store, setStore] = directories.ensure(directory)
    const vcsCache = directories.vcs(directory)
    const task = vcsCache
      ? bootstrapDirectory({
          directory,
          sdk: clients.for(directory),
          store,
          setStore,
          vcsCache,
          loadSessions: sessions.load,
          loadFailedTitle: i18n.t("projects.fail.load", { project: fileNameOf(directory) }),
          unknownErrorText: i18n.t("errors.unknown"),
        })
      : Promise.resolve()
    booting.set(directory, task)
    void task.finally(() => {
      directories.unpin(directory)
      booting.delete(directory)
    })
    return task
  }

  function bootstrap() {
    return bootstrapGlobal({
      globalSDK: engine.client,
      connectErrorTitle: i18n.t("engine.unreachable"),
      connectErrorDescription: i18n.t("engine.connectFailed", { url: engine.url }),
      requestFailedTitle: i18n.t("shared.state.requestFailed"),
      unknownErrorText: i18n.t("errors.unknown"),
      setGlobalStore,
    })
  }

  function routeEvent(directory: string, frame: EventFrame) {
    if (directory === GLOBAL_CHANNEL) {
      applyGlobalEvent({
        frame,
        project: globalStore.project,
        refresh: queue.refresh,
        provisioningChanged: announceProvisioningChanged,
        setGlobalProject: (next) =>
          typeof next === "function" ? setGlobalStore("project", produce(next)) : setGlobalStore("project", next),
      })
      return
    }
    const target = directories.get(directory)
    if (!target) return
    directories.touch(directory)
    applyDirectoryEvent({
      frame,
      directory,
      store: target[0],
      setStore: target[1],
      push: queue.push,
    })
  }

  onCleanup(engine.event.listen((message) => routeEvent(message.name, message.details)))
  onCleanup(engine.reconnected.on(() => queue.refresh()))
  onCleanup(onSessionRestored(() => queue.refresh()))
  onCleanup(() => queue.dispose())
  onCleanup(() => directories.directories().forEach((directory) => directories.release(directory)))

  onMount(() => {
    void bootstrap()
    const ticker = setInterval(() => queue.refresh(), PERIODIC_REFRESH_MS)
    onCleanup(() => clearInterval(ticker))
  })

  return {
    data: globalStore,
    set: setGlobalStore,
    get ready() {
      return globalStore.ready
    },
    get error() {
      return globalStore.error
    },
    child: directories.child,
    client: clients.for,
    bootstrap,
    refresh: (directory: string) => queue.push(directory),
    project: {
      loadSessions: sessions.load,
      meta: (directory: string, patch: ProjectMeta) => directories.setProjectMeta(directory, patch),
      icon: (directory: string, value: string | undefined) => directories.setProjectIcon(directory, value),
    },
  }
}

type WorkspaceStoreValue = ReturnType<typeof buildWorkspaceStore>

const WorkspaceStoreContext = createContext<WorkspaceStoreValue>()

export function WorkspaceStoreProvider(props: ParentProps) {
  const sync = buildWorkspaceStore()
  return (
    <Show when={sync.ready}>
      <WorkspaceStoreContext.Provider value={sync}>{props.children}</WorkspaceStoreContext.Provider>
    </Show>
  )
}

export function useWorkspaceStore() {
  const value = useContext(WorkspaceStoreContext)
  if (!value) throw new Error("useWorkspaceStore must be used within WorkspaceStoreProvider")
  return value
}

export { canDisposeDirectory, pickDirectoriesToEvict } from "./store/eviction"
export { estimateRootSessionTotal, loadRootSessionsWithFallback } from "./store/session-load"
