import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { useHost } from "@/context/host/host-bridge"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { checkServerHealth, settledHealth } from "@/utils/server-health"
import {
  normalizeServerUrl,
  projectBucket,
  serverAfterRemoval,
  serverDisplayName,
  withProjectMoved,
  withProjectOpened,
  type StoredProject,
} from "./engine-urls"

export { normalizeServerUrl, serverDisplayName } from "./engine-urls"

const HEALTH_POLL_MS = 10_000

type SavedEngines = {
  list: string[]
  projects: Record<string, StoredProject[]>
  lastProject: Record<string, string>
}

const withUrl = (input: string, apply: (url: string) => void) => {
  const url = normalizeServerUrl(input)
  if (url) apply(url)
}

function createEngineConnection(props: { defaultUrl: string }) {
  const fetcher = useHost().fetch ?? globalThis.fetch
  const fallbackUrl = () => normalizeServerUrl(props.defaultUrl)

  const storage = StoreScope.app("server")
  const [saved, setSaved, , ready] = createStoredState(
    storage,
    createStore<SavedEngines>({ list: [], projects: {}, lastProject: {} }),
  )
  const [live, setLive] = createStore({ active: "", healthy: undefined as boolean | undefined })
  const [retryCount, setRetryCount] = createSignal(0)

  createEffect(() => {
    if (!ready() || live.active) return
    const url = fallbackUrl()
    if (url) setLive("active", url)
  })

  createEffect(() => {
    const url = live.active
    retryCount()
    if (!url) return
    setLive("healthy", undefined)
    const probe = { alive: true, running: false, misses: 0 }
    const poll = () => {
      if (probe.running) return
      probe.running = true
      void checkServerHealth(url, fetcher)
        .then((result) => {
          if (!probe.alive) return
          const settled = settledHealth({ current: live.healthy, healthy: result.healthy, misses: probe.misses })
          probe.misses = settled.misses
          setLive("healthy", settled.shown)
        })
        .finally(() => {
          probe.running = false
        })
    }
    poll()
    const timer = setInterval(poll, HEALTH_POLL_MS)
    onCleanup(() => {
      probe.alive = false
      clearInterval(timer)
    })
  })

  const bucket = createMemo(() => projectBucket(live.active))
  const bucketProjects = () => saved.projects[bucket()] ?? []

  const withBucket = (apply: (key: string) => void) => {
    const key = bucket()
    if (key) apply(key)
  }

  const setExpanded = (directory: string, expanded: boolean) =>
    withBucket((key) => {
      const index = bucketProjects().findIndex((entry) => entry.worktree === directory)
      if (index !== -1) setSaved("projects", key, index, "expanded", expanded)
    })

  const projects = {
    list: createMemo(bucketProjects),
    open: (directory: string) =>
      withBucket((key) => {
        const next = withProjectOpened(bucketProjects(), directory)
        if (next) setSaved("projects", key, next)
      }),
    close: (directory: string) =>
      withBucket((key) =>
        setSaved(
          "projects",
          key,
          bucketProjects().filter((entry) => entry.worktree !== directory),
        ),
      ),
    expand: (directory: string) => setExpanded(directory, true),
    collapse: (directory: string) => setExpanded(directory, false),
    move: (directory: string, toIndex: number) =>
      withBucket((key) => {
        const next = withProjectMoved(bucketProjects(), directory, toIndex)
        if (next) setSaved("projects", key, next)
      }),
    last: () => {
      const key = bucket()
      return key ? saved.lastProject[key] : undefined
    },
    touch: (directory: string) => withBucket((key) => setSaved("lastProject", key, directory)),
  }

  const addServer = (url: string) =>
    batch(() => {
      const remembered = url === fallbackUrl() || saved.list.includes(url)
      if (!remembered) setSaved("list", [...saved.list, url])
      setLive("active", url)
    })

  const removeServer = (url: string) => {
    const next = serverAfterRemoval({ list: saved.list, active: live.active, removed: url, fallback: fallbackUrl() })
    batch(() => {
      setSaved("list", (list) => list.filter((entry) => entry !== url))
      setLive("active", next)
    })
  }

  return {
    ready: createMemo(() => ready() && !!live.active),
    healthy: () => live.healthy,
    isLocal: createMemo(() => bucket() === "local"),
    get url() {
      return live.active
    },
    get name() {
      return serverDisplayName(live.active)
    },
    get list() {
      return saved.list
    },
    setActive: (input: string) => withUrl(input, (url) => setLive("active", url)),
    add: (input: string) => withUrl(input, addServer),
    remove: (input: string) => withUrl(input, removeServer),
    retry: () => setRetryCount((count) => count + 1),
    projects,
  }
}

export const { use: useEngineConnection, Provider: EngineConnectionProvider } = defineScopedContext({
  label: "EngineConnection",
  build: createEngineConnection,
})
