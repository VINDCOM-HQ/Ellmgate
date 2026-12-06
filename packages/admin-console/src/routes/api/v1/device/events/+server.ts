import {
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RESYNC_REQUIRED_EVENT,
  SSE_RETRY_MS,
  SSE_STREAM_ERROR_EVENT,
  encodeSseEvent,
  encodeSseRetry,
} from "@ellmgate-ai/util/sse"
import { DeviceConfigEvents } from "@vindcom/platform-core/device-api/config-events"
import { requireDeviceCaller } from "#lib/server/device-caller.ts"
import { createSubscriber } from "#lib/server/redis.ts"
import { handleError } from "#lib/server/api-utils.ts"
import type Redis from "ioredis"
import type { RequestHandler } from "./$types"

const CONFIG_CHANGED_EVENT = "config.changed"
const EVENTS_UNAVAILABLE = JSON.stringify({
  code: "events_unavailable",
  message: "Configuration events are unavailable; poll for configuration instead.",
})
const LAST_EVENT_ID_PATTERN = /^[0-9]{1,15}$/

function lastEventIdOf(request: Request): number | null {
  const raw = request.headers.get("last-event-id")?.trim()
  if (!raw || !LAST_EVENT_ID_PATTERN.test(raw)) return null
  return Number(raw)
}

function configChangedPayload(message: string): string | null {
  try {
    const parsed = DeviceConfigEvents.ConfigChanged.safeParse(JSON.parse(message))
    return parsed.success ? JSON.stringify(parsed.data) : null
  } catch {
    return null
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const caller = await requireDeviceCaller(request, "config")
    if (caller.kind === "respond") return caller.response
    const channel = `config:changed:${caller.auth.tenantId}`
    const resumedFrom = lastEventIdOf(request)

    let disposed = false
    let lastId = resumedFrom ?? 0
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null
    let subscriber: Redis | null = null
    let messageHandler: ((receivedChannel: string, message: string) => void) | null = null

    const nextId = (): string => {
      lastId += 1
      return String(lastId)
    }

    const closeClient = (client: Redis): void => {
      client
        .unsubscribe(channel)
        .catch(() => {})
        .finally(() => {
          client.quit().catch(() => client.disconnect())
        })
    }

    const closeSubscriber = (): void => {
      const client = subscriber
      if (!client) return
      subscriber = null
      if (messageHandler) {
        client.removeListener("message", messageHandler)
        messageHandler = null
      }
      closeClient(client)
    }

    const cleanup = (): void => {
      disposed = true
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
      closeSubscriber()
    }

    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder()

        const send = (data: string) => {
          if (disposed) return
          try {
            controller.enqueue(encoder.encode(data))
          } catch {
            cleanup()
          }
        }

        const fail = (): void => {
          if (disposed) return
          closeSubscriber()
          send(encodeSseEvent({ event: SSE_STREAM_ERROR_EVENT, id: nextId(), data: EVENTS_UNAVAILABLE }))
          cleanup()
          try {
            controller.close()
          } catch {}
        }

        request.signal.addEventListener("abort", cleanup)

        send(encodeSseRetry(SSE_RETRY_MS))
        if (resumedFrom !== null) {
          send(encodeSseEvent({ event: SSE_RESYNC_REQUIRED_EVENT, id: nextId(), data: "{}" }))
        }

        keepaliveTimer = setInterval(() => {
          send(SSE_KEEPALIVE_FRAME)
        }, SSE_KEEPALIVE_INTERVAL_MS)

        try {
          const client = await createSubscriber()
          if (!client) throw new Error("Redis not available")
          if (disposed) {
            closeClient(client)
            return
          }

          subscriber = client
          messageHandler = (receivedChannel, message) => {
            if (receivedChannel !== channel) return
            const payload = configChangedPayload(message)
            if (payload === null) return
            send(encodeSseEvent({ event: CONFIG_CHANGED_EVENT, id: nextId(), data: payload }))
          }

          client.on("message", messageHandler)
          client.on("error", fail)
          await client.subscribe(channel)

          if (disposed) closeSubscriber()
        } catch {
          fail()
        }
      },

      cancel() {
        cleanup()
      },
    })

    return new Response(stream, {
      headers: {
        ...caller.enrollment.responseHeaders,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    })
  } catch (e) {
    return handleError(e)
  }
}
