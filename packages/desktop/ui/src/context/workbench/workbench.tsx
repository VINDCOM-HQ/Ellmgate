import { batch, createEffect, createMemo, onCleanup, onMount } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { StoreScope, createStoredState, forgetStoredState } from "@/utils/stored-state"
import { useWorkspaceStore } from "../workspace/workspace-store"
import { useEngineConnection } from "../engine/engine-connection"
import { createScrollMemory } from "./scroll-memory"
import { createPanelControls } from "./panels"
import { createProjectList } from "./project-list"
import { SCOPED_STORE_KEYS, claimPaneKey, pickPaneKeysToDrop, splitPaneKey } from "./pane-keys"
import { createSessionControls } from "./sessions"
import { initialWorkbenchState } from "./state"

export { getAvatarColors, type AvatarColorKey } from "./avatar"
export { createPaneKeyReader, claimPaneKey, pickPaneKeysToDrop } from "./pane-keys"
export type { LocalProject } from "./projects"
export type { ReviewDiffStyle } from "./state"

const SESSION_KEY_LIMIT = 50
const SCROLL_FLUSH_DELAY_MS = 250

function forgetScopedState(keys: readonly string[]) {
  for (const parts of keys.map(splitPaneKey)) {
    if (!parts) continue
    for (const key of SCOPED_STORE_KEYS) {
      void forgetStoredState(StoreScope.nearest(parts.dir, parts.session, key))
    }
  }
}

function flushOnPageExit(flush: () => void) {
  const onHidden = () => {
    if (document.visibilityState === "hidden") flush()
  }
  window.addEventListener("pagehide", flush)
  document.addEventListener("visibilitychange", onHidden)
  return () => {
    window.removeEventListener("pagehide", flush)
    document.removeEventListener("visibilitychange", onHidden)
  }
}

function createWorkbench() {
  const [store, setStore, , ready] = createStoredState(StoreScope.app("layout"), createStore(initialWorkbenchState()))

  const lastUsed = new Map<string, number>()
  const tracking = { active: undefined as string | undefined, prunedOnce: false }

  const prune = (keep?: string) => {
    const doomed = pickPaneKeysToDrop({
      keep,
      max: SESSION_KEY_LIMIT,
      used: lastUsed,
      view: Object.keys(store.sessionView),
      tabs: Object.keys(store.sessionTabs),
    })
    if (doomed.length === 0) return
    setStore(
      produce((draft) => {
        doomed.forEach((key) => {
          delete draft.sessionView[key]
          delete draft.sessionTabs[key]
        })
      }),
    )
    scroll.drop(doomed)
    forgetScopedState(doomed)
    doomed.forEach((key) => lastUsed.delete(key))
  }

  const pruneOnceReady = (key: string | undefined) => {
    if (!ready() || tracking.prunedOnce || !key) return
    tracking.prunedOnce = true
    prune(key)
  }

  const touch = (key: string) => {
    tracking.active = key
    lastUsed.set(key, Date.now())
    pruneOnceReady(key)
  }

  const scroll = createScrollMemory({
    debounceMs: SCROLL_FLUSH_DELAY_MS,
    getSnapshot: (key) => store.sessionView[key]?.scroll,
    onFlush: (key, next) => {
      if (store.sessionView[key]) setStore("sessionView", key, "scroll", (prev) => ({ ...(prev ?? {}), ...next }))
      else setStore("sessionView", key, { scroll: next })
      prune(tracking.active ?? key)
    },
  })

  createEffect(() => pruneOnceReady(tracking.active))

  onMount(() => {
    const detach = flushOnPageExit(() => batch(() => scroll.flushAll()))
    onCleanup(() => {
      detach()
      scroll.dispose()
    })
  })

  const sessions = createSessionControls({
    store,
    setStore,
    scroll,
    touch,
    prune,
    ensureKey: (key) => claimPaneKey(key, touch, scroll.seed),
    activeKey: () => tracking.active,
  })

  return { store, setStore, ready, sessions }
}

export const { use: useWorkbench, Provider: WorkbenchProvider } = defineScopedContext({
  label: "Workbench",
  build: () => {
    const state = createWorkbench()
    const { store, setStore, sessions } = state
    const projects = createProjectList({
      workspaceStore: useWorkspaceStore(),
      engineLink: useEngineConnection(),
    })

    return {
      ready: state.ready,
      handoff: {
        tabs: createMemo(() => store.handoff?.tabs),
        setTabs: (dir: string, id: string) => setStore("handoff", "tabs", { dir, id, at: Date.now() }),
        clearTabs() {
          if (store.handoff?.tabs) setStore("handoff", "tabs", undefined)
        },
      },
      projects,
      ...createPanelControls({ store, setStore }),
      pendingMessage: sessions.pendingMessage,
      view: sessions.view,
      tabs: sessions.tabs,
    }
  },
})
