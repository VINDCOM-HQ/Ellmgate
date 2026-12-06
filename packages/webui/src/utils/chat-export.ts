import type { GatewayMessage } from "@/api/gateway-client"

function roleHeading(m: GatewayMessage): string {
  if (m.role === "assistant") {
    const model = m.modelId ? ` (${m.modelId})` : ""
    return `## Assistant${model}`
  }
  if (m.role === "system") return "## System"
  return "## You"
}

export function sessionToMarkdown(title: string, messages: GatewayMessage[]): string {
  const safeTitle = title.trim() || "Conversation"
  const exportedAt = new Date().toISOString()
  const lines: string[] = [`# ${safeTitle}`, "", `_Exported ${exportedAt}_`, ""]
  for (const m of messages) {
    lines.push(roleHeading(m), "", m.content.trim(), "")
  }
  return lines.join("\n")
}

export function exportFilename(title: string, ext: string): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "conversation"
  const stamp = new Date().toISOString().slice(0, 10)
  return `${slug}-${stamp}.${ext}`
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
