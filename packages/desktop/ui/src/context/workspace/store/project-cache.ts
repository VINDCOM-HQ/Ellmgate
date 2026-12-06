import { createEffect, untrack } from "solid-js"
import { createStore, type SetStoreFunction, type Store } from "solid-js/store"
import type { Workspace } from "@ellmgate-ai/sdk"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { stripProjectIconUrls } from "./utils"
import type { GlobalState } from "./types"

export function openProjectCache() {
  const [cache, setCache, , ready] = createStoredState(
    StoreScope.app("globalSync.project"),
    createStore({ value: [] as Workspace[] }),
  )
  return { cache, setCache, ready }
}

type ProjectCache = ReturnType<typeof openProjectCache>

export function bindProjectCache(
  projects: ProjectCache,
  globalStore: Store<GlobalState>,
  setGlobalStore: SetStoreFunction<GlobalState>,
) {
  createEffect(() => {
    if (!projects.ready()) return
    if (globalStore.project.length > 0 || projects.cache.value.length === 0) return
    setGlobalStore("project", projects.cache.value)
  })

  createEffect(() => {
    if (!projects.ready()) return
    const live = globalStore.project
    const cachedCount = untrack(() => projects.cache.value.length)
    if (live.length === 0 && cachedCount > 0) return
    projects.setCache("value", live.map(stripProjectIconUrls))
  })
}
