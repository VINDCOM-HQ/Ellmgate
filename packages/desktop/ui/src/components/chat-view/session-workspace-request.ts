import type { MessageBlock } from "@ellmgate-ai/sdk"

export type BrowserAction = "capture" | "inspect"
export type BrowserRequest = { view: "browser"; address: string } | { view: "browser"; action: BrowserAction }
export type WorkspaceRequest = { view: "terminal" } | BrowserRequest

export function previewAddress(value: string): string | undefined {
  const authority = /^https?:\/\/([^/?#@]+)(?:[/?#]|$)/.exec(value)?.[1]
  if (!authority || value.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (!url.hostname || url.port === "0" || url.username || url.password) return
    if (["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) &&
      (!url.port || authority.slice(0, authority.lastIndexOf(":")) !== url.hostname)) return
    return url.href
  } catch {
    return
  }
}

export function workspaceRequest(block: MessageBlock, sessionId?: string): WorkspaceRequest | undefined {
  if (
    block.type !== "tool_call" ||
    block.sessionId !== sessionId ||
    block.executor !== "engine" ||
    block.toolName !== "session_view" ||
    block.progress.status !== "succeeded"
  ) return

  const { view, url, action } = block.progress.input
  if (view === "terminal" && url === undefined && action === undefined) return { view }
  if (view !== "browser") return
  if (url === undefined && (action === "capture" || action === "inspect")) return { view, action }
  if (action !== undefined || typeof url !== "string") return
  const address = previewAddress(url)
  return address ? { view, address } : undefined
}
