import type { MessageBlock } from "@ellmgate-ai/sdk"
import type { KitStringKey, KitStringParams } from "../../../providers/kit-strings"

export type Translate = (key: KitStringKey, params?: KitStringParams) => string

type Fields = Record<string, unknown>

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function decodeNested(text: string): unknown {
  const once = tryJson(text)
  return typeof once === "string" ? tryJson(once.trim()) : once
}

function embeddedJson(text: string): unknown {
  const direct = decodeNested(text)
  if (direct !== undefined) return direct
  const open = text.indexOf("{")
  const close = text.lastIndexOf("}")
  return open >= 0 && close > open ? decodeNested(text.slice(open, close + 1)) : undefined
}

function stringField(fields: Fields, key: string): string | undefined {
  const value = fields[key]
  return typeof value === "string" && value ? value : undefined
}

function describeErrorObject(error: Fields): string | undefined {
  const type = stringField(error, "type")
  const message = stringField(error, "message")
  if (type && message) return `${type}: ${message}`
  return message ?? type ?? stringField(error, "code")
}

export function readableError(raw: string): string {
  const payload = embeddedJson(raw.replace(/^Error:\s*/, "").trim())
  if (!isFields(payload)) return raw
  const nested = isFields(payload.error) ? describeErrorObject(payload.error) : undefined
  return nested ?? stringField(payload, "message") ?? stringField(payload, "error") ?? raw
}

const TOOL_STATUS: Readonly<Record<string, KitStringKey>> = {
  task: "kit.progress.delegating",
  todowrite: "kit.progress.planning",
  todoread: "kit.progress.planning",
  read: "kit.progress.reading",
  list: "kit.progress.searchingCode",
  grep: "kit.progress.searchingCode",
  glob: "kit.progress.searchingCode",
  webfetch: "kit.progress.searchingWeb",
  edit: "kit.progress.editing",
  write: "kit.progress.editing",
  bash: "kit.progress.shell",
}

const BOLD_LEAD = /^\*\*(.+?)\*\*/

export function statusForBlock(block: MessageBlock | undefined, t: Translate): string | undefined {
  if (!block) return undefined
  if (block.type === "tool_call") {
    const key = TOOL_STATUS[block.toolName]
    return key ? t(key) : undefined
  }
  if (block.type === "reasoning") {
    const topic = BOLD_LEAD.exec((block.text ?? "").trimStart())?.[1]?.trim()
    return topic ? t("kit.progress.thinkingAbout", { topic }) : t("kit.progress.thinking")
  }
  if (block.type === "text") return t("kit.progress.starting")
  return undefined
}

export function formatTokens(total: number): string {
  return total >= 1000 ? `${(total / 1000).toFixed(1)}k tokens` : `${total} tokens`
}

export function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}...` : text
}
