import { createEffect, createRoot } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { createScopedCache } from "@/utils/scoped-cache"
import { orientSelection, type FileViewState, type SelectedLineRange } from "./types"
import { joinScopeKey, splitScopeKey } from "../scope-key"

const SESSION_CAPACITY = 20
const FILES_PER_VIEW = 500

export function overflowKeys(keys: readonly string[], keep: string | undefined, max = FILES_PER_VIEW) {
  const excess = keys.length - max
  if (excess <= 0) return []
  return keys.filter((key) => key !== keep).slice(0, excess)
}

function openViewState(dir: string, id: string | undefined) {
  const [view, setView, , ready] = createStoredState(
    StoreScope.nearest(dir, id, "file-view"),
    createStore<{ file: Record<string, FileViewState> }>({ file: {} }),
  )

  const trim = (keep?: string) => {
    const doomed = overflowKeys(Object.keys(view.file), keep)
    if (doomed.length === 0) return
    setView(produce((draft) => doomed.forEach((key) => delete draft.file[key])))
  }

  const initialTrim = { done: false }
  createEffect(() => {
    if (!ready() || initialTrim.done) return
    initialTrim.done = true
    trim()
  })

  const patch = <K extends keyof FileViewState>(path: string, field: K, value: FileViewState[K]) => {
    setView("file", path, (current) => (current?.[field] === value ? current : { ...current, [field]: value }))
    trim(path)
  }

  return {
    ready,
    scrollTop: (path: string) => view.file[path]?.scrollTop,
    scrollLeft: (path: string) => view.file[path]?.scrollLeft,
    selectedLines: (path: string) => view.file[path]?.selectedLines,
    setScrollTop: (path: string, top: number) => patch(path, "scrollTop", top),
    setScrollLeft: (path: string, left: number) => patch(path, "scrollLeft", left),
    setSelectedLines: (path: string, range: SelectedLineRange | null) =>
      patch(path, "selectedLines", range ? orientSelection(range) : null),
  }
}

export function createFileViewCache() {
  const cache = createScopedCache(
    (key) => {
      const { dir, id } = splitScopeKey(key)
      return createRoot((dispose) => ({ value: openViewState(dir, id), dispose }))
    },
    { maxEntries: SESSION_CAPACITY, dispose: (entry) => entry.dispose() },
  )

  return {
    load: (dir: string, id: string | undefined) => cache.get(joinScopeKey(dir, id)).value,
    clear: () => cache.clear(),
  }
}
