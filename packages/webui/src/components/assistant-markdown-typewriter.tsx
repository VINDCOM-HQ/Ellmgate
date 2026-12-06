import { Markdown } from "@ellmgate-ai/ui/files/markdown"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"

type Props = {
  fullText: string
  onComplete: () => void
  onTick?: () => void
  cacheKeyPrefix: string
  class: string
}

const CHARS_PER_FRAME = 4
const MD_THROTTLE_MS = 50

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function AssistantMarkdownTypewriter(props: Props) {
  const [visibleCount, setVisibleCount] = createSignal(0)

  const visibleText = createMemo(() => {
    const text = props.fullText
    const units = Array.from(text)
    return units.slice(0, visibleCount()).join("")
  })

  const [displayText, setDisplayText] = createSignal("")
  let throttleTimer: ReturnType<typeof setTimeout> | undefined
  let lastThrottle = 0

  createEffect(() => {
    const next = visibleText()
    const now = Date.now()
    const remaining = MD_THROTTLE_MS - (now - lastThrottle)
    if (remaining <= 0) {
      if (throttleTimer) {
        clearTimeout(throttleTimer)
        throttleTimer = undefined
      }
      lastThrottle = now
      setDisplayText(next)
      props.onTick?.()
      return
    }
    if (throttleTimer) clearTimeout(throttleTimer)
    throttleTimer = setTimeout(() => {
      lastThrottle = Date.now()
      setDisplayText(next)
      props.onTick?.()
      throttleTimer = undefined
    }, remaining)
  })

  onCleanup(() => {
    if (throttleTimer) clearTimeout(throttleTimer)
  })

  createEffect(() => {
    const text = props.fullText
    const units = Array.from(text)

    if (units.length === 0) {
      queueMicrotask(() => props.onComplete())
      return
    }

    if (prefersReducedMotion()) {
      setVisibleCount(units.length)
      setDisplayText(units.join(""))
      queueMicrotask(() => props.onComplete())
      return
    }

    setVisibleCount(0)
    setDisplayText("")
    lastThrottle = 0
    let cancelled = false
    let at = 0
    let completed = false

    const tick = () => {
      if (cancelled) return
      at += CHARS_PER_FRAME
      if (at >= units.length) {
        setVisibleCount(units.length)
        if (throttleTimer) {
          clearTimeout(throttleTimer)
          throttleTimer = undefined
        }
        lastThrottle = Date.now()
        setDisplayText(units.join(""))
        props.onTick?.()
        if (!completed) {
          completed = true
          props.onComplete()
        }
        return
      }
      setVisibleCount(at)
      requestAnimationFrame(tick)
    }

    const id = requestAnimationFrame(tick)
    onCleanup(() => {
      cancelled = true
      cancelAnimationFrame(id)
    })
  })

  return <Markdown text={displayText()} cacheKey={`${props.cacheKeyPrefix}-typewriter`} class={props.class} />
}
