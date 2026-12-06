import type { ThreadMessage } from "@/types/chat-thread"

const NON_FINAL_FINISH = new Set(["tool-calls", "unknown"])

export function assistantTurnCompleteForWebui(info: ThreadMessage): boolean {
  if (info.role !== "assistant") return false
  if (info.error !== undefined) return true
  if (info.finish !== undefined && !NON_FINAL_FINISH.has(info.finish)) return true
  return false
}
