import type { ThreadBlock, ThreadMessage } from "@/types/chat-thread"

export function markdownSourceFromParts(parts: ThreadBlock[]): string {
  const chunks: string[] = []
  for (const p of parts) {
    if (p.type === "text" && p.text.trim()) chunks.push(p.text)
  }
  return chunks.join("\n\n")
}

export function supplementaryPartLines(parts: ThreadBlock[]): string[] {
  return parts.flatMap((p) => (p.type === "file" ? [`File: ${p.filename ?? "attachment"}`] : []))
}

export function messageRole(m: ThreadMessage): "user" | "assistant" {
  return m.role
}
