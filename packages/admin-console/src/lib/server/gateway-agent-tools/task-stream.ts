import {
  SSE_CONTENT_TYPE,
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RETRY_MS,
  encodeSseEvent,
  encodeSseRetry,
} from "@ellmgate-ai/util/sse"

export const TASK_OUTPUT_APPENDED_EVENT = "task.output.appended"
export const TASK_FINISHED_EVENT = "task.finished"
export const TASK_FAILED_EVENT = "task.failed"
const TASK_FAILED_MESSAGE = "Sub-agent task failed"

function acceptsWithWeight(part: string): boolean {
  const [range, ...parameters] = part.split(";").map((piece) => piece.trim().toLowerCase())
  if (range !== SSE_CONTENT_TYPE) return false
  const weight = parameters.find((parameter) => parameter.startsWith("q="))
  return weight === undefined || Number(weight.slice(2)) > 0
}

export function wantsEventStream(request: Request): boolean {
  const accept = request.headers.get("accept")
  return accept !== null && accept.split(",").some(acceptsWithWeight)
}

export function taskEventStream(
  run: (onChunk: (chunk: string) => void) => Promise<string>,
  keepaliveMs: number = SSE_KEEPALIVE_INTERVAL_MS,
): Response {
  let lastId = 0
  let keepalive: ReturnType<typeof setInterval> | null = null
  const stopKeepalive = () => {
    if (keepalive) clearInterval(keepalive)
    keepalive = null
  }
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder()
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text))
        } catch {
          stopKeepalive()
        }
      }
      const send = (event: string, data: Record<string, string>) => {
        lastId += 1
        write(encodeSseEvent({ event, id: String(lastId), data: JSON.stringify(data) }))
      }
      write(encodeSseRetry(SSE_RETRY_MS))
      keepalive = setInterval(() => write(SSE_KEEPALIVE_FRAME), keepaliveMs)
      try {
        const output = await run((chunk) => {
          if (chunk.length > 0) send(TASK_OUTPUT_APPENDED_EVENT, { content: chunk })
        })
        send(TASK_FINISHED_EVENT, { output })
      } catch {
        send(TASK_FAILED_EVENT, { message: TASK_FAILED_MESSAGE })
      } finally {
        stopKeepalive()
        try {
          controller.close()
        } catch {}
      }
    },
    cancel() {
      stopKeepalive()
    },
  })
  return new Response(stream, {
    headers: {
      "Content-Type": SSE_CONTENT_TYPE,
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
