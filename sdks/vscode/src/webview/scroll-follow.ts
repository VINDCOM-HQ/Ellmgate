import { useEffect, useRef, useState } from "preact/hooks"

export const FOLLOW_SLACK_PX = 32

export type ScrollMetrics = { readonly scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }

export function isNearBottom(metrics: ScrollMetrics): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight < FOLLOW_SLACK_PX
}

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
}

export function useScrollFollow(trigger: readonly unknown[], conversation: string | undefined) {
  const ref = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [showJump, setShowJump] = useState(false)

  useEffect(() => {
    following.current = true
    setShowJump(false)
    const node = ref.current
    if (node) node.scrollTop = node.scrollHeight
  }, [conversation])

  useEffect(() => {
    const node = ref.current
    if (node && following.current) node.scrollTop = node.scrollHeight
  }, trigger)

  const onScroll = () => {
    const node = ref.current
    if (!node) return
    following.current = isNearBottom(node)
    setShowJump(!following.current)
  }

  const jumpToLatest = () => {
    following.current = true
    setShowJump(false)
    const node = ref.current
    if (node) node.scrollTo({ top: node.scrollHeight, behavior: scrollBehavior() })
  }

  return { ref, showJump, onScroll, jumpToLatest }
}
