import { CONTEXT, engineHeaders, parseJson } from "./lib"

export type EngineEvent = { event: string; data: Record<string, unknown> }

export type EventTap = { events: EngineEvent[]; stop: () => void }

function frameData(frame: string): string {
  return frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("")
}

export function tapEngineEvents(): EventTap {
  const events: EngineEvent[] = []
  const controller = new AbortController()
  const pump = async (): Promise<void> => {
    const response = await fetch(`${CONTEXT.engine_url}/api/v1/events`, {
      headers: { ...engineHeaders(), accept: "text/event-stream" },
      signal: controller.signal,
    })
    const reader = response.body?.getReader()
    if (!reader) return
    const decoder = new TextDecoder()
    let buffer = ""
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() ?? ""
      for (const frame of frames) {
        const parsed = parseJson(frameData(frame))
        if (parsed && typeof parsed.event === "string") {
          events.push({ event: parsed.event, data: (parsed.data as Record<string, unknown>) ?? {} })
        }
      }
    }
  }
  pump().catch(() => undefined)
  return { events, stop: () => controller.abort() }
}

export function sessionOf(event: EngineEvent): string {
  const session = event.data.session as Record<string, unknown> | undefined
  return String(event.data.sessionId ?? session?.id ?? "")
}

export function compactingOf(event: EngineEvent): number | null {
  const session = event.data.session as { compactingSince?: number } | undefined
  return typeof session?.compactingSince === "number" ? session.compactingSince : null
}
