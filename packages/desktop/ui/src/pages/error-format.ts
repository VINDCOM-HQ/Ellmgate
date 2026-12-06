import type { useLocale } from "@/context/locale/locale"

export type InitError = { name: string; data: Record<string, unknown> }

export type Translator = ReturnType<typeof useLocale>["t"]

const RULE = "─".repeat(40)

export function isInitError(error: unknown): error is InitError {
  if (typeof error !== "object" || error === null) return false
  return "name" in error && "data" in error && typeof (error as InitError).data === "object"
}

export function safeJson(value: unknown): string {
  const visited = new WeakSet<object>()
  const encoded = JSON.stringify(
    value,
    (_key, current: unknown) => {
      if (typeof current === "bigint") return current.toString()
      if (typeof current !== "object" || current === null) return current
      if (visited.has(current)) return "[Circular]"
      visited.add(current)
      return current
    },
    2,
  )
  return encoded ?? String(value)
}

export function describeInitError(error: InitError): string {
  return typeof error.data.message === "string" ? error.data.message : safeJson(error.data)
}

const causedBy = (depth: number, t: Translator) => (depth > 0 ? `\n${RULE}\n${t("errors.cause")}\n` : "")

function describeThrown(error: Error, t: Translator, depth: number, parent?: string): string {
  const prefix = causedBy(depth, t)
  const repeated = depth > 0 && parent === error.message
  const header = error.message ? `${error.name}: ${error.message}` : error.name
  const trace = error.stack?.trim()
  const body = (() => {
    if (!trace) return repeated ? undefined : header
    const leadsWithHeader = trace.startsWith(header)
    if (!repeated) return leadsWithHeader ? trace : `${header}\n${trace}`
    if (!leadsWithHeader) return trace
    return trace.split("\n").slice(1).join("\n").trim() || undefined
  })()
  const cause = error.cause ? formatErrorChain(error.cause, t, depth + 1, error.message) : ""
  return [body === undefined ? "" : prefix + body, cause].filter(Boolean).join("\n\n")
}

export function formatErrorChain(error: unknown, t: Translator, depth = 0, parent?: string): string {
  if (!error) return t("errors.unknown")
  const lead = causedBy(depth, t)
  const echoesParent = (message: string) => depth > 0 && parent === message
  if (isInitError(error)) {
    const described = describeInitError(error)
    return echoesParent(described) ? "" : `${lead}${error.name}\n${described}`
  }
  if (error instanceof Error) return describeThrown(error, t, depth, parent)
  if (typeof error === "string") return echoesParent(error) ? "" : lead + error
  return lead + safeJson(error)
}

export const formatError = (error: unknown, t: Translator) => formatErrorChain(error, t, 0)
