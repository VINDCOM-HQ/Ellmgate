import { useLocation, useNavigate } from "@solidjs/router"
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js"
import type { PromptMessage } from "@ellmgate-ai/sdk"

const MESSAGE_ANCHOR = /^#?message-([^/]+)(?:\/block-([^/]+))?$/

export const messageIdFromHash = (hash: string): string | undefined => MESSAGE_ANCHOR.exec(hash)?.[1]

export const CHAT_SEARCH_RESELECT = "ellmgate-chat-search-reselect"

export const blockIdFromHash = (hash: string): string | undefined => MESSAGE_ANCHOR.exec(hash)?.[2]

export const chatSearchHash = (messageId: string, blockId: string) => "#message-" + messageId + "/block-" + blockId

export const offsetWithin = (rootTop: number, rootScroll: number, elementTop: number) =>
  elementTop - rootTop + rootScroll

type HashScrollDeps = {
  sessionKey: () => string
  sessionId: () => string | undefined
  messagesReady: () => boolean
  visibleUserMessages: () => PromptMessage[]
  searchTurn: (messageId: string) => { turn: PromptMessage; reply: boolean } | undefined
  expandReply: (turnId: string) => void
  hasOlder: (sessionId: string) => boolean
  loadingOlder: (sessionId: string) => boolean
  loadOlder: (sessionId: string) => Promise<void>
  turnStart: () => number
  currentMessageId: () => string | undefined
  pendingMessage: () => string | undefined
  setPendingMessage: (value: string | undefined) => void
  setActiveMessage: (message: PromptMessage | undefined) => void
  setTurnStart: (value: number) => void
  scheduleTurnBackfill: () => void
  follow: { detach: () => void; snapToEnd: () => void }
  scroller: () => HTMLDivElement | undefined
  anchor: (id: string) => string
  scheduleScrollState: (el: HTMLDivElement) => void
  consumePendingMessage: (key: string) => string | undefined
}

export const useSessionHashScroll = (deps: HashScrollDeps) => {
  const route = useLocation()
  const navigate = useNavigate()
  const [searchActivation, activateSearch] = createSignal(0)
  const ready = () => !!deps.sessionId() && deps.messagesReady()
  let mounted = true
  onCleanup(() => { mounted = false })

  const clearMessageHash = () => {
    if (!location.hash) return
    if (blockIdFromHash(location.hash)) {
      navigate(route.pathname + route.search, { replace: true, scroll: false, resolve: false })
      return
    }
    history.replaceState(history.state, "", location.href.split("#")[0])
  }

  const writeHash = (id: string) => history.replaceState(history.state, "", `#${deps.anchor(id)}`)

  const bringIntoView = (target: Element, behavior: ScrollBehavior, inset = 0) => {
    const viewport = deps.scroller()
    if (!viewport) return false
    const top = offsetWithin(
      viewport.getBoundingClientRect().top,
      viewport.scrollTop,
      target.getBoundingClientRect().top,
    )
    viewport.scrollTo({ top: top - viewport.clientHeight * inset, behavior })
    return true
  }

  const revealAnchor = (id: string, behavior: ScrollBehavior, attempts: number, immediate: boolean) => {
    const key = deps.sessionKey()
    const attempt = (left: number) => {
      if (!mounted || deps.sessionKey() !== key) return
      const viewport = deps.scroller()
      const node = document.getElementById(deps.anchor(id))
      if (node && viewport?.contains(node) && bringIntoView(node, behavior)) return
      if (left > 1) requestAnimationFrame(() => attempt(left - 1))
    }
    if (immediate) attempt(attempts)
    else requestAnimationFrame(() => attempt(attempts))
  }

  const scrollToMessage = (message: PromptMessage, behavior: ScrollBehavior = "smooth") => {
    deps.setActiveMessage(message)
    const position = deps.visibleUserMessages().findIndex((item) => item.id === message.id)
    const hidden = position >= 0 && position < deps.turnStart()
    if (hidden) {
      deps.setTurnStart(position)
      deps.scheduleTurnBackfill()
    }
    revealAnchor(message.id, behavior, 2, !hidden)
    writeHash(message.id)
  }

  const settleAtBottom = () => {
    deps.follow.snapToEnd()
    const viewport = deps.scroller()
    if (viewport) deps.scheduleScrollState(viewport)
  }

  const applyHash = (behavior: ScrollBehavior) => {
    const fragment = location.hash.slice(1)
    if (!fragment) return settleAtBottom()
    if (blockIdFromHash(fragment)) return

    const messageId = messageIdFromHash(fragment)
    if (messageId) {
      deps.follow.detach()
      const match = deps.visibleUserMessages().find((item) => item.id === messageId)
      if (match) scrollToMessage(match, behavior)
      return
    }

    const element = document.getElementById(fragment)
    if (!element) return settleAtBottom()
    deps.follow.detach()
    bringIntoView(element, behavior)
  }

  createEffect(
    on(deps.sessionKey, (key) => {
      deps.setPendingMessage(deps.sessionId() ? deps.consumePendingMessage(key) : undefined)
    }),
  )

  createEffect(() => {
    const key = deps.sessionKey()
    if (!ready()) return
    const frame = requestAnimationFrame(() => {
      if (deps.sessionKey() === key) applyHash("auto")
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })

  createEffect(() => {
    if (!ready()) return
    const turns = deps.visibleUserMessages()
    deps.turnStart()
    const pending = deps.pendingMessage()
    const wanted = pending ?? (blockIdFromHash(location.hash) ? undefined : messageIdFromHash(location.hash))
    if (!wanted || deps.currentMessageId() === wanted) return
    const match = turns.find((item) => item.id === wanted)
    if (!match) return
    if (pending === wanted) deps.setPendingMessage(undefined)
    deps.follow.detach()
    const key = deps.sessionKey()
    requestAnimationFrame(() => {
      if (mounted && deps.sessionKey() === key) scrollToMessage(match, "auto")
    })
  })

  createEffect(
    on(
      () => [deps.sessionKey(), route.hash, searchActivation()] as const,
      ([key, hash]) => {
        const messageId = messageIdFromHash(hash)
        const blockId = blockIdFromHash(hash)
        if (!messageId || !blockId) return

        let complete = false
        let loading = false
        let active = true
        onCleanup(() => {
          active = false
        })
        const current = () => active && deps.sessionKey() === key && route.hash === hash
        const locateBlock = () => deps.scroller()?.querySelector('[data-chat-block="' + CSS.escape(blockId) + '"]')

        const [olderPage, setOlderPage] = createSignal(0)
        createEffect(() => {
          olderPage()
          const id = deps.sessionId()
          if (!id || !ready() || complete) return
          const target = deps.searchTurn(messageId)
          if (!target) {
            if (deps.hasOlder(id) && !deps.loadingOlder(id) && !loading) {
              loading = true
              deps
                .loadOlder(id)
                .catch(() => {
                  complete = true
                })
                .finally(() => {
                  loading = false
                  if (current() && !complete) setOlderPage((page) => page + 1)
                })
            }
            return
          }

          complete = true
          const position = deps.visibleUserMessages().findIndex((turn) => turn.id === target.turn.id)
          untrack(() => {
            deps.follow.detach()
            deps.setActiveMessage(target.turn)
            if (position >= 0 && position < deps.turnStart()) deps.setTurnStart(position)
            if (target.reply && !locateBlock()) deps.expandReply(target.turn.id)

            const reveal = (remaining: number) => {
              if (!current()) return
              const node = locateBlock()
              if (node) {
                node
                  .closest('[data-component="user-turn"][data-expanded="false"][data-can-expand="true"]')
                  ?.querySelector<HTMLButtonElement>('[data-slot="user-turn-expand"]')
                  ?.click()
                if (bringIntoView(node, "auto", 0.25)) return
              }
              if (remaining > 0) requestAnimationFrame(() => reveal(remaining - 1))
            }
            requestAnimationFrame(() => reveal(12))
          })
        })
      },
    ),
  )

  const applyHashNextFrame = () => {
    const key = deps.sessionKey()
    requestAnimationFrame(() => {
      if (mounted && deps.sessionKey() === key) applyHash("auto")
    })
  }

  createEffect(() => {
    if (!ready()) return
    const revealAgain = () => activateSearch((count) => count + 1)
    window.addEventListener("hashchange", applyHashNextFrame)
    window.addEventListener(CHAT_SEARCH_RESELECT, revealAgain)
    onCleanup(() => {
      window.removeEventListener("hashchange", applyHashNextFrame)
      window.removeEventListener(CHAT_SEARCH_RESELECT, revealAgain)
    })
  })

  return { clearMessageHash, scrollToMessage, applyHash }
}
