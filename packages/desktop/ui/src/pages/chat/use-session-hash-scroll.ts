import { createEffect, on, onCleanup } from "solid-js"
import type { PromptMessage } from "@ellmgate-ai/sdk"

const MESSAGE_ANCHOR = /^#?message-(.+)$/

export const messageIdFromHash = (hash: string): string | undefined => MESSAGE_ANCHOR.exec(hash)?.[1]

export const offsetWithin = (rootTop: number, rootScroll: number, elementTop: number) =>
  elementTop - rootTop + rootScroll

type HashScrollDeps = {
  sessionKey: () => string
  sessionId: () => string | undefined
  messagesReady: () => boolean
  visibleUserMessages: () => PromptMessage[]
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
  const ready = () => !!deps.sessionId() && deps.messagesReady()

  const clearMessageHash = () => {
    if (!location.hash) return
    history.replaceState(null, "", location.href.split("#")[0])
  }

  const writeHash = (id: string) => history.replaceState(null, "", `#${deps.anchor(id)}`)

  const bringIntoView = (target: Element, behavior: ScrollBehavior) => {
    const viewport = deps.scroller()
    if (!viewport) return false
    const top = offsetWithin(
      viewport.getBoundingClientRect().top,
      viewport.scrollTop,
      target.getBoundingClientRect().top,
    )
    viewport.scrollTo({ top, behavior })
    return true
  }

  const revealAnchor = (id: string, behavior: ScrollBehavior, attempts: number, immediate: boolean) => {
    const attempt = (left: number) => {
      const node = document.getElementById(deps.anchor(id))
      if (node && bringIntoView(node, behavior)) return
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

  const applyHashNextFrame = () => requestAnimationFrame(() => applyHash("auto"))

  createEffect(
    on(deps.sessionKey, (key) => {
      if (!deps.sessionId()) return
      const queued = deps.consumePendingMessage(key)
      if (queued) deps.setPendingMessage(queued)
    }),
  )

  createEffect(() => {
    if (ready()) applyHashNextFrame()
  })

  createEffect(() => {
    if (!ready()) return
    const turns = deps.visibleUserMessages()
    deps.turnStart()
    const pending = deps.pendingMessage()
    const wanted = pending ?? messageIdFromHash(location.hash)
    if (!wanted || deps.currentMessageId() === wanted) return
    const match = turns.find((item) => item.id === wanted)
    if (!match) return
    if (pending === wanted) deps.setPendingMessage(undefined)
    deps.follow.detach()
    requestAnimationFrame(() => scrollToMessage(match, "auto"))
  })

  createEffect(() => {
    if (!ready()) return
    window.addEventListener("hashchange", applyHashNextFrame)
    onCleanup(() => window.removeEventListener("hashchange", applyHashNextFrame))
  })

  return { clearMessageHash, scrollToMessage, applyHash }
}
