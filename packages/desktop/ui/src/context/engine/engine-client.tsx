import { connectEngine, type EventFrame } from "@ellmgate-ai/sdk"
import { defineScopedContext } from "@ellmgate-ai/ui/providers/scoped-context"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { batch, onCleanup } from "solid-js"
import { useHost } from "../host/host-bridge"
import { useEngineConnection } from "./engine-connection"
import {
  HEARTBEAT_UNAUTHORIZED_EVENT,
  LICENSE_STATUS_EVENT,
  isEngineHeartbeatUnauthorized,
  licenseStatusFromEngineEvent,
} from "@/utils/engine-account-status"
import { announceSessionExpired, isEngineSessionExpired, withSessionExpiry } from "@/utils/session-expiry"
import { streamEngineEvents } from "./engine-event-stream"
import { createEventBatcher, type RoutedEvent } from "./event-batcher"

export const GLOBAL_CHANNEL = "global"

const RECONNECT_DELAY_MS = 1_000
const YIELD_EVERY_MS = 8

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function channelOf(frame: EventFrame): string {
  return frame.workspace ?? GLOBAL_CHANNEL
}

function announceAccountSignals(frame: EventFrame) {
  const licence = licenseStatusFromEngineEvent(frame.event, frame.data)
  if (licence) window.dispatchEvent(new CustomEvent(LICENSE_STATUS_EVENT, { detail: licence }))
  if (isEngineHeartbeatUnauthorized(frame.event)) window.dispatchEvent(new CustomEvent(HEARTBEAT_UNAUTHORIZED_EVENT))
  if (isEngineSessionExpired(frame.event)) announceSessionExpired()
}

function createReconnectSignal() {
  const listeners = new Set<() => void>()
  return {
    on(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    emit: () => listeners.forEach((listener) => listener()),
  }
}

function createEngineClient() {
  const connection = useEngineConnection()
  const host = useHost()
  const stop = new AbortController()

  const baseFetch = host.fetch ?? globalThis.fetch
  const authenticatedFetch = withSessionExpiry(baseFetch)

  const emitter = createGlobalEmitter<{ [key: string]: EventFrame }>()
  const reconnected = createReconnectSignal()
  const batcher = createEventBatcher({
    deliver: (events: readonly RoutedEvent[]) =>
      batch(() => events.forEach((event) => emitter.emit(event.directory, event.frame))),
  })

  const link = { everConnected: false }

  const announceOpen = () => {
    if (link.everConnected) reconnected.emit()
    link.everConnected = true
  }

  async function consume() {
    const frames = streamEngineEvents({
      baseUrl: connection.url,
      fetch: authenticatedFetch,
      signal: stop.signal,
      onOpen: announceOpen,
    })
    let lastYield = Date.now()
    for await (const frame of frames) {
      if (frame.event === "stream.resync_required") reconnected.emit()
      batcher.push({ directory: channelOf(frame), frame })
      if (frame.workspace === null) announceAccountSignals(frame)
      if (Date.now() - lastYield < YIELD_EVERY_MS) continue
      lastYield = Date.now()
      await pause(0)
    }
  }

  async function listen() {
    while (!stop.signal.aborted) {
      await consume()
        .catch(() => undefined)
        .finally(() => batcher.flush())
      if (stop.signal.aborted) return
      await pause(RECONNECT_DELAY_MS)
    }
  }

  void listen().catch(() => undefined)

  onCleanup(() => {
    stop.abort()
    batcher.flush()
  })

  const client = connectEngine({ baseUrl: connection.url, fetch: authenticatedFetch, throwOnError: true })
  const forWorkspace = (workspace: string) =>
    connectEngine({ baseUrl: connection.url, fetch: authenticatedFetch, workspace, throwOnError: true })

  return { url: connection.url, client, forWorkspace, event: emitter, reconnected, fetch: authenticatedFetch }
}

export const { use: useEngineClient, Provider: EngineClientProvider } = defineScopedContext({
  label: "EngineClient",
  build: createEngineClient,
})
