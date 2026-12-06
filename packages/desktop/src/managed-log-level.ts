import { engineHttpRequest, parseEngineJson, type EngineEndpoint } from "@ellmgate-ai/sdk/engine-http"
import type { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import z from "zod"

export const EFFECTIVE_SETTINGS_PATH = "/api/v1/settings/effective"

const OK = 200
const TIMEOUT_MS = 10_000

const Envelope = z.object({ data: z.unknown() })

export type ManagedLogLevelRead =
  | {
      readonly kind: "read"
      readonly level: LoggingSettings.Level | undefined
      readonly debugUntil: string | undefined
    }
  | { readonly kind: "unavailable" }

export async function readManagedLogLevel(
  fetcher: EngineProvision.Fetcher,
  endpoint: EngineEndpoint,
): Promise<ManagedLogLevelRead> {
  try {
    const planned = engineHttpRequest(endpoint, { method: "GET", path: EFFECTIVE_SETTINGS_PATH })
    const response = await fetcher(planned.url, {
      method: planned.method,
      headers: planned.headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status !== OK) return { kind: "unavailable" }
    const envelope = Envelope.safeParse(parseEngineJson(await response.text()))
    if (!envelope.success) return { kind: "unavailable" }
    const logging = LoggingSettings.fromEffectiveSettings(envelope.data.data)
    return {
      kind: "read",
      level: LoggingSettings.deliveredLevel(logging, "desktop"),
      debugUntil: logging?.debugUntil,
    }
  } catch {
    return { kind: "unavailable" }
  }
}

export async function refreshManagedLogLevel(
  fetcher: EngineProvision.Fetcher,
  endpoint: EngineEndpoint,
  apply: (level: LoggingSettings.Level | undefined, debugUntil: string | undefined) => void,
): Promise<ManagedLogLevelRead> {
  const read = await readManagedLogLevel(fetcher, endpoint)
  if (read.kind === "read") apply(read.level, read.debugUntil)
  return read
}
