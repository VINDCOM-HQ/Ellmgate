export const SSE_CONTENT_TYPE = "text/event-stream"
export const SSE_DEFAULT_EVENT = "message"
export const SSE_RESYNC_REQUIRED_EVENT = "stream.resync_required"
export const SSE_STREAM_ERROR_EVENT = "stream.error"
export const SSE_KEEPALIVE_INTERVAL_MS = 15_000
export const SSE_KEEPALIVE_FRAME = ": keepalive\n\n"
export const SSE_RETRY_MS = 5_000

const DEFAULT_MAX_LENGTH = 1_048_576
const BOM = "﻿"

export type SseMessage = {
  readonly event: string
  readonly data: string
  readonly id: string
}

export type SseLimits = {
  readonly maxLineLength: number
  readonly maxEventLength: number
}

export type SseStreamErrorCode =
  | "line_too_long"
  | "event_too_large"
  | "stream_failed"
  | "not_event_stream"
  | "ended_without_terminal"

export class SseStreamError extends Error {
  readonly code: SseStreamErrorCode

  constructor(code: SseStreamErrorCode) {
    super(`sse_${code}`)
    this.name = "SseStreamError"
    this.code = code
  }
}

export type SseParser = {
  push(chunk: string): SseMessage[]
  pushBytes(chunk: Uint8Array): SseMessage[]
  finish(): SseMessage[]
  retryMs(): number | undefined
  lastEventId(): string
}

type FrameState = {
  event: string
  data: string
  hasData: boolean
}

const emptyFrame = (): FrameState => ({ event: "", data: "", hasData: false })

function lineEnd(buffer: string, start: number): { end: number; next: number } | undefined {
  for (let index = start; index < buffer.length; index++) {
    const char = buffer[index]
    if (char === "\n") return { end: index, next: index + 1 }
    if (char !== "\r") continue
    if (index + 1 >= buffer.length) return undefined
    return { end: index, next: buffer[index + 1] === "\n" ? index + 2 : index + 1 }
  }
  return undefined
}

function fieldOf(line: string): { field: string; value: string } {
  const colon = line.indexOf(":")
  if (colon === -1) return { field: line, value: "" }
  const raw = line.slice(colon + 1)
  return { field: line.slice(0, colon), value: raw.startsWith(" ") ? raw.slice(1) : raw }
}

export function createSseParser(limits?: Partial<SseLimits>): SseParser {
  const maxLineLength = limits?.maxLineLength ?? DEFAULT_MAX_LENGTH
  const maxEventLength = limits?.maxEventLength ?? DEFAULT_MAX_LENGTH
  const decoder = new TextDecoder()
  let buffer = ""
  let started = false
  let failed = false
  let frame = emptyFrame()
  let lastEventId = ""
  let retry: number | undefined

  const dispatch = (): SseMessage | undefined => {
    const current = frame
    frame = emptyFrame()
    if (!current.hasData) return undefined
    return { event: current.event || SSE_DEFAULT_EVENT, data: current.data, id: lastEventId }
  }

  const appendData = (value: string): void => {
    const separator = frame.hasData ? 1 : 0
    if (frame.data.length + separator + value.length > maxEventLength) throw new SseStreamError("event_too_large")
    frame = { ...frame, data: frame.hasData ? `${frame.data}\n${value}` : value, hasData: true }
  }

  const processLine = (line: string): SseMessage | undefined => {
    if (line.length === 0) return dispatch()
    if (line.startsWith(":")) return undefined
    const { field, value } = fieldOf(line)
    if (field === "event") frame = { ...frame, event: value }
    else if (field === "data") appendData(value)
    else if (field === "id" && !value.includes("\0")) lastEventId = value
    else if (field === "retry" && /^[0-9]+$/.test(value)) retry = Number(value)
    return undefined
  }

  const drain = (): SseMessage[] => {
    const messages: SseMessage[] = []
    let start = 0
    for (let next = lineEnd(buffer, start); next; next = lineEnd(buffer, start)) {
      const line = buffer.slice(start, next.end)
      start = next.next
      const dispatched = processLine(line)
      if (dispatched) messages.push(dispatched)
    }
    buffer = buffer.slice(start)
    if (buffer.length > maxLineLength) throw new SseStreamError("line_too_long")
    return messages
  }

  const push = (chunk: string): SseMessage[] => {
    if (failed) throw new SseStreamError("stream_failed")
    buffer += chunk
    if (!started && buffer.length > 0) {
      started = true
      if (buffer.startsWith(BOM)) buffer = buffer.slice(BOM.length)
    }
    try {
      return drain()
    } catch (error) {
      failed = true
      buffer = ""
      throw error
    }
  }

  const finish = (): SseMessage[] => {
    const tail = failed ? "" : decoder.decode()
    const pending = `${buffer}${tail}`
    const messages = !failed && pending.endsWith("\r") ? push(`${tail}\n`) : []
    buffer = ""
    frame = emptyFrame()
    return messages
  }

  return {
    push,
    pushBytes: (chunk) => push(decoder.decode(chunk, { stream: true })),
    finish,
    retryMs: () => retry,
    lastEventId: () => lastEventId,
  }
}

export function isEventStream(contentType: string | null | undefined): boolean {
  const essence = contentType?.split(";")[0]?.trim().toLowerCase()
  return essence === SSE_CONTENT_TYPE
}

export function assertEventStream(response: Response): void {
  if (!isEventStream(response.headers.get("content-type"))) throw new SseStreamError("not_event_stream")
}

export type SseHandlerResult = void | "stop"

export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onMessage: (message: SseMessage) => SseHandlerResult,
  limits?: Partial<SseLimits>,
): Promise<void> {
  const parser = createSseParser(limits)
  const reader = body.getReader()
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      for (const message of parser.pushBytes(next.value)) {
        if (onMessage(message) === "stop") return
      }
    }
    for (const message of parser.finish()) {
      if (onMessage(message) === "stop") return
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function assertSingleLine(value: string): void {
  if (value.length === 0 || /[\r\n\0]/.test(value))
    throw new Error("An SSE event name or id must be one non-empty line")
}

export function encodeSseEvent(frame: { readonly event: string; readonly id: string; readonly data: string }): string {
  assertSingleLine(frame.event)
  assertSingleLine(frame.id)
  const lines = frame.data.split(/\r\n|\r|\n/).map((line) => `data: ${line}\n`)
  return `id: ${frame.id}\nevent: ${frame.event}\n${lines.join("")}\n`
}

export function encodeSseRetry(retryMs: number): string {
  return `retry: ${Math.max(0, Math.trunc(retryMs))}\n\n`
}
