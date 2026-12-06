import { batch, createMemo, type Accessor } from "solid-js"
import type { SetStoreFunction, Store } from "solid-js/store"
import { itemsMatch } from "@/utils/list-equality"
import type { ScrollMark, createScrollMemory } from "./scroll-memory"
import { createPaneKeyReader } from "./pane-keys"
import {
  visibleTabs,
  withActiveTab,
  withTabClosed,
  withTabList,
  withTabMoved,
  withTabOpened,
  type SessionTabs,
} from "./session-tabs"
import { type WorkbenchState, type ReviewDiffStyle, type SessionView } from "./state"

export const PENDING_MESSAGE_TTL_MS = 2 * 60 * 1000

type SessionDeps = {
  store: Store<WorkbenchState>
  setStore: SetStoreFunction<WorkbenchState>
  scroll: ReturnType<typeof createScrollMemory>
  ensureKey: (key: string) => void
  touch: (key: string) => void
  prune: (keep: string) => void
  activeKey: () => string | undefined
}

type KeySource = string | Accessor<string>

const blankView = (patch: Partial<SessionView>): SessionView => ({ scroll: {}, ...patch })

function toggleable(opened: Accessor<boolean>, assign: (next: boolean) => void) {
  return {
    opened,
    open: () => assign(true),
    close: () => assign(false),
    toggle: () => assign(!opened()),
  }
}

export function createSessionControls(deps: SessionDeps) {
  const { store, setStore, scroll } = deps

  const writeView = (key: string, patch: Partial<SessionView>) => {
    if (store.sessionView[key]) {
      setStore("sessionView", key, patch)
      return false
    }
    setStore("sessionView", key, blankView(patch))
    return true
  }

  const assignReviewPanel = (next: boolean) => {
    const review = store.review
    if (review && (review.panelOpened ?? false) === next) return
    const diffStyle: ReviewDiffStyle = review?.diffStyle ?? "split"
    setStore("review", { ...review, diffStyle, panelOpened: next })
  }

  const rememberPending = (sessionKey: string, messageId: string) => {
    deps.touch(sessionKey)
    const created = writeView(sessionKey, { pendingMessage: messageId, pendingMessageAt: Date.now() })
    if (created) deps.prune(deps.activeKey() ?? sessionKey)
  }

  const takePending = (sessionKey: string) => {
    const saved = store.sessionView[sessionKey]
    const messageId = saved?.pendingMessage
    const savedAt = saved?.pendingMessageAt
    if (!messageId || !savedAt) return undefined
    setStore("sessionView", sessionKey, { pendingMessage: undefined, pendingMessageAt: undefined })
    const expired = Date.now() - savedAt > PENDING_MESSAGE_TTL_MS
    return expired ? undefined : messageId
  }

  const pendingMessage = { set: rememberPending, consume: takePending }

  function view(source: KeySource) {
    const key = createPaneKeyReader(source, deps.ensureKey)
    const current = createMemo(() => store.sessionView[key()] ?? blankView({}))
    const reviewPanelOpened = createMemo(() => store.review?.panelOpened ?? false)
    return {
      scroll: (tab: string) => scroll.scroll(key(), tab),
      setScroll: (tab: string, pos: ScrollMark) => scroll.setScroll(key(), tab, pos),
      reviewPanel: toggleable(reviewPanelOpened, assignReviewPanel),
      review: {
        open: createMemo(() => current().reviewOpen),
        setOpen: (paths: string[]) => {
          const session = key()
          const existing = store.sessionView[session]
          if (!existing || !itemsMatch(existing.reviewOpen, paths)) writeView(session, { reviewOpen: paths })
        },
      },
    }
  }

  function tabs(source: KeySource) {
    const key = createPaneKeyReader(source, deps.ensureKey)
    const entry = createMemo<SessionTabs>(() => store.sessionTabs[key()] ?? { all: [] })
    const commit = (next: SessionTabs | undefined) => {
      if (next) setStore("sessionTabs", key(), next)
    }
    const read = () => store.sessionTabs[key()]
    return {
      tabs: entry,
      active: createMemo(() => entry().active),
      all: createMemo(() => visibleTabs(entry())),
      setActive: (tab: string | undefined) => commit(withActiveTab(read(), tab)),
      setAll: (all: string[]) => commit(withTabList(read(), all)),
      open: async (tab: string) => commit(withTabOpened(read(), tab)),
      close: (tab: string) => batch(() => commit(withTabClosed(read(), tab))),
      move: (tab: string, to: number) => commit(withTabMoved(read(), tab, to)),
    }
  }

  return { pendingMessage, view, tabs }
}
