import { UrlValidation } from "@vindcom/platform-core/security/url-validation"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { HouseClient } from "@vindcom/platform-core/http/client-header"
import { REQUEST_ID_HEADER, uuidV7 } from "@vindcom/platform-core/http/request-id"

export const WEBUI_HEARTBEAT_INTERVAL_MS = 60_000

export function webuiHeartbeatHostname(origin: string): string {
  const url = new URL(origin)
  const port = url.port || (url.protocol === "https:" ? "443" : "80")
  return `webui:${url.hostname}:${port}`
}

export function buildWebuiHeartbeatPayload(
  origin: string,
  agentVersion: string,
  startedAtMs: number,
  sessionCount: number,
): DeviceHeartbeat.Request {
  return {
    hostname: webuiHeartbeatHostname(origin),
    agentVersion,
    agentType: "webui",
    sessionCount,
    uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
    machineUpn: origin,
  }
}

export interface WebuiHeartbeatRunnerOptions {
  adminConsoleUrl: string
  origin: string
  agentVersion: string
  getBearerToken: () => string
  getSessionCount?: () => number
  intervalMs?: number
  fetchFn?: typeof fetch
}

export interface WebuiHeartbeatRunner {
  start: () => void
  stop: () => void
}

export function createWebuiHeartbeatRunner(options: WebuiHeartbeatRunnerOptions): WebuiHeartbeatRunner {
  const intervalMs = options.intervalMs ?? WEBUI_HEARTBEAT_INTERVAL_MS
  const fetchFn = options.fetchFn ?? fetch
  const startedAt = Date.now()
  let timer: ReturnType<typeof setInterval> | null = null

  const sendOnce = async (): Promise<void> => {
    const token = options.getBearerToken()
    if (!token || token.split(".").length !== 3) return

    const body = buildWebuiHeartbeatPayload(
      options.origin,
      options.agentVersion,
      startedAt,
      options.getSessionCount?.() ?? 0,
    )

    try {
      await fetchFn(UrlValidation.joinUrl(options.adminConsoleUrl, DeviceHeartbeat.PATH), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          [HouseClient.HEADER]: HouseClient.header("webui", options.agentVersion),
          [REQUEST_ID_HEADER]: uuidV7(),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
    } catch {}
  }

  return {
    start: () => {
      if (timer) return
      void sendOnce()
      timer = setInterval(() => {
        void sendOnce()
      }, intervalMs)
    },
    stop: () => {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
    },
  }
}
