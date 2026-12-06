export const CHAT_THREAD_TOP_INSET_PX = 80

export function readChatThreadTopInsetPx(): number {
  if (typeof document === "undefined") return CHAT_THREAD_TOP_INSET_PX
  const themed = document.querySelector(".webui-chat-theme")
  if (!themed) return CHAT_THREAD_TOP_INSET_PX
  const raw = getComputedStyle(themed).getPropertyValue("--webui-chat-thread-top-inset").trim()
  if (!raw) return CHAT_THREAD_TOP_INSET_PX
  if (raw.endsWith("rem")) {
    const rem = Number.parseFloat(raw)
    if (!Number.isFinite(rem)) return CHAT_THREAD_TOP_INSET_PX
    const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    return Math.round(rem * rootPx)
  }
  if (raw.endsWith("px")) {
    const px = Number.parseFloat(raw)
    return Number.isFinite(px) ? px : CHAT_THREAD_TOP_INSET_PX
  }
  return CHAT_THREAD_TOP_INSET_PX
}
