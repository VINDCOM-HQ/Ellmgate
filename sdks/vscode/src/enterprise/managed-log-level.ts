import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { fetchEngine } from "../panel/engine-fetch"
import { engineDataOf, engineHeadersWithoutWorkspace, engineUrl, type EngineTarget } from "../panel/engine-v1"
import type { AgentConnection } from "../panel/agent-server"
import { applyManagedLogLevel, extensionLog } from "./extension-log"

export const EFFECTIVE_SETTINGS_PATH = "/settings/effective"

const OK = 200

export type SettingsAnswer = { readonly status: number; readonly json: () => Promise<unknown> }

export type SettingsRequest = (url: string, headers: Record<string, string>) => Promise<SettingsAnswer>

export type ManagedLogLevelRead =
  | {
      readonly kind: "read"
      readonly level: LoggingSettings.Level | undefined
      readonly debugUntil: string | undefined
    }
  | { readonly kind: "unavailable" }

export async function readManagedLogLevel(
  target: Omit<EngineTarget, "directory">,
  request: SettingsRequest,
): Promise<ManagedLogLevelRead> {
  try {
    const answer = await request(engineUrl(target, EFFECTIVE_SETTINGS_PATH), engineHeadersWithoutWorkspace(target))
    if (answer.status !== OK) return { kind: "unavailable" }
    const logging = LoggingSettings.fromEffectiveSettings(engineDataOf(await answer.json()))
    return {
      kind: "read",
      level: LoggingSettings.deliveredLevel(logging, "vscode"),
      debugUntil: logging?.debugUntil,
    }
  } catch {
    return { kind: "unavailable" }
  }
}

export async function refreshManagedLogLevel(
  target: Omit<EngineTarget, "directory">,
  request: SettingsRequest,
): Promise<void> {
  const read = await readManagedLogLevel(target, request)
  if (read.kind === "read") {
    applyManagedLogLevel(read.level, read.debugUntil)
    return
  }
  extensionLog().warn("managed log level could not be read; the last level stays in effect")
}

function connectionRequest(connection: AgentConnection): SettingsRequest {
  return async (url, headers) => {
    const response = await fetchEngine(url, { headers, dispatcher: connection.dispatcher })
    return { status: response.status, json: () => response.json() }
  }
}

export async function refreshManagedLogLevelFrom(engineConnection: () => Promise<AgentConnection>): Promise<void> {
  try {
    const connection = await engineConnection()
    await refreshManagedLogLevel(connection, connectionRequest(connection))
  } catch {
    extensionLog().warn("managed log level could not be read; the engine is not running")
  }
}
