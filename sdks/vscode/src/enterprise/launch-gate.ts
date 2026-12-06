import path from "path"
import type { LicenseBlockedReason } from "@vindcom/platform-core/schemas/license-blocked-reason"
import { engineHeaders, engineUrl } from "../panel/engine-v1"
import { licenseBlockedText } from "./license-blocked-text"

export interface LaunchDecisionInput {
  enterprise: boolean
  licenseBlockedReason: LicenseBlockedReason.Code | null
  notConfiguredMessage: string
}

export type LaunchDecision = { blocked: false } | { blocked: true; reason: string }

export function resolveLaunchDecision(input: LaunchDecisionInput): LaunchDecision {
  if (!input.enterprise) {
    return { blocked: true, reason: input.notConfiguredMessage }
  }
  if (input.licenseBlockedReason === null) return { blocked: false }
  return { blocked: true, reason: licenseBlockedText(input.licenseBlockedReason) }
}

export interface TerminalConnection {
  baseUrl: string
  socketPath?: string
  basicAuth?: { username: string; password: string }
}

export interface TerminalLaunchInput {
  connection: TerminalConnection
  tuiPath: string
  directory: string
  adminConsoleUrl: string | undefined
  passwordFile?: string
}

export interface TerminalLaunch {
  shellPath: string
  shellArgs: string[]
  env: Record<string, string>
}

function attachTarget(connection: TerminalConnection): string {
  if (connection.socketPath === undefined) return connection.baseUrl
  if (!connection.socketPath.startsWith("/")) throw new Error("The engine socket path must be absolute.")
  return `unix:${connection.socketPath}`
}

export function needsPasswordFile(connection: TerminalConnection): string | undefined {
  if (connection.socketPath !== undefined || !connection.basicAuth) return undefined
  return connection.basicAuth.password
}

function passwordArgs(input: TerminalLaunchInput): string[] {
  if (needsPasswordFile(input.connection) === undefined) return []
  if (!input.passwordFile) throw new Error("The engine password needs a private password file for the terminal.")
  if (!path.isAbsolute(input.passwordFile) && !path.win32.isAbsolute(input.passwordFile)) {
    throw new Error("The terminal password file path must be absolute.")
  }
  return ["--password-file", input.passwordFile]
}

export function resolveTerminalLaunch(input: TerminalLaunchInput): TerminalLaunch {
  const consoleEnv: Record<string, string> = input.adminConsoleUrl
    ? { ELLMGATE_ADMIN_CONSOLE_URL: input.adminConsoleUrl }
    : {}
  return {
    shellPath: input.tuiPath,
    shellArgs: ["attach", attachTarget(input.connection), "--dir", input.directory, ...passwordArgs(input)],
    env: { ELLMGATE_CALLER: "vscode", ...consoleEnv },
  }
}

export interface PromptTarget {
  baseUrl: string
  authHeader: string | undefined
  directory: string
}

export interface AppendPromptRequest {
  url: string
  init: { method: "POST"; headers: Record<string, string>; body: string }
}

export function appendPromptRequest(target: PromptTarget, text: string): AppendPromptRequest {
  return {
    url: engineUrl(target, "/client-commands"),
    init: {
      method: "POST",
      headers: engineHeaders(target, { Accept: "application/json", "Content-Type": "application/json" }),
      body: JSON.stringify({ target: "terminal_client", command: { kind: "append_prompt", text } }),
    },
  }
}
