import { batch, createEffect, createMemo, createRoot, onCleanup } from "solid-js"
import { createStore, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { useParams } from "@solidjs/router"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { createScopedCache } from "@/utils/scoped-cache"
import type { SelectedLineRange } from "@/context/files/file-store"
import { flattenByTime, insertByTime } from "./notes-timeline"
import { joinScopeKey, splitScopeKey } from "../scope-key"

export type LineNote = {
  id: string
  file: string
  comment: string
  selection: SelectedLineRange
  time: number
}

type FocusTarget = { id: string; file: string }
type MaybeFocus = FocusTarget | null
type FocusUpdate = MaybeFocus | ((value: MaybeFocus) => MaybeFocus)
type NoteStore = { comments: Record<string, LineNote[]> }
type NewNote = Omit<LineNote, "id" | "time">
type SessionView = { focus: MaybeFocus; active: MaybeFocus; timeline: LineNote[] }

const SESSION_CAPACITY = 20

const unlessTargets = (id: string) => (value: MaybeFocus) => (value?.id === id ? null : value)

function createNoteSessionState(store: Store<NoteStore>, setStore: SetStoreFunction<NoteStore>) {
  const [view, setView] = createStore<SessionView>({
    focus: null,
    active: null,
    timeline: flattenByTime(store.comments),
  })

  const setFocus = (value: FocusUpdate) => setView("focus", value)
  const setActive = (value: FocusUpdate) => setView("active", value)

  const add = (input: NewNote) => {
    const created: LineNote = { id: crypto.randomUUID(), time: Date.now(), ...input }
    batch(() => {
      setStore("comments", input.file, (existing) => [...(existing ?? []), created])
      setView("timeline", (timeline) => insertByTime(timeline, created))
      setFocus({ file: input.file, id: created.id })
    })
    return created
  }

  const remove = (file: string, id: string) =>
    batch(() => {
      setStore("comments", file, (existing) => (existing ?? []).filter((entry) => entry.id !== id))
      setView("timeline", (timeline) => timeline.filter((entry) => entry.file !== file || entry.id !== id))
      setFocus(unlessTargets(id))
    })

  const clear = () =>
    batch(() => {
      setStore("comments", reconcile({}))
      setView({ timeline: [], focus: null, active: null })
    })

  return {
    list: (file: string) => store.comments[file] ?? [],
    all: () => view.timeline,
    add,
    remove,
    clear,
    focus: () => view.focus,
    setFocus,
    clearFocus: () => setView("focus", null),
    active: () => view.active,
    setActive,
    clearActive: () => setView("active", null),
    reindex: () => setView("timeline", flattenByTime(store.comments)),
  }
}

export function createReviewNotesForTest(comments: Record<string, LineNote[]> = {}) {
  const [store, setStore] = createStore<NoteStore>({ comments })
  return createNoteSessionState(store, setStore)
}

function openNoteSession(dir: string, id: string | undefined) {
  const target = StoreScope.nearest(dir, id, "comments")
  const [saved, setSaved, , loaded] = createStoredState(target, createStore<NoteStore>({ comments: {} }))
  const { reindex, ...session } = createNoteSessionState(saved, setSaved)
  createEffect(() => {
    if (loaded()) reindex()
  })
  return { ready: loaded, ...session }
}

function createReviewNotes() {
  const params = useParams()
  const sessions = createScopedCache(
    (key) => {
      const { dir, id } = splitScopeKey(key)
      return createRoot((dispose) => ({ value: openNoteSession(dir, id), dispose }))
    },
    { maxEntries: SESSION_CAPACITY, dispose: (entry) => entry.dispose() },
  )
  onCleanup(() => sessions.clear())

  const current = createMemo(() => sessions.get(joinScopeKey(params.dir!, params.id)).value)

  return {
    ready: () => current().ready(),
    list: (file: string) => current().list(file),
    all: () => current().all(),
    add: (input: NewNote) => current().add(input),
    remove: (file: string, id: string) => current().remove(file, id),
    clear: () => current().clear(),
    focus: () => current().focus(),
    setFocus: (focus: MaybeFocus) => current().setFocus(focus),
    clearFocus: () => current().clearFocus(),
    active: () => current().active(),
    setActive: (active: MaybeFocus) => current().setActive(active),
    clearActive: () => current().clearActive(),
  }
}

export const { use: useReviewNotes, Provider: ReviewNotesProvider } = defineScopedContext({
  label: "ReviewNotes",
  holdUntilReady: false,
  build: createReviewNotes,
})
