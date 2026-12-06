import { CONSOLE_ASSISTANT_CLIENT_ID, CONSOLE_CHAT_CLIENT_ID } from "./console-client-ids"

export const TOKEN_USAGE_SOURCES = {
  WEBUI: "webui",
  TUI: "tui",
  DESKTOP: "desktop",
  VSCODE: "vscode",
  INTEGRATION: "integration",
  CONSOLE_ASSISTANT: "console_assistant",
  ADMIN_CHAT: "admin_chat",
  EVALUATION: "evaluation",
} as const

export const GATEWAY_SUPPLIED_USAGE_SOURCES = [TOKEN_USAGE_SOURCES.EVALUATION] as const

export type TokenUsageSource = (typeof TOKEN_USAGE_SOURCES)[keyof typeof TOKEN_USAGE_SOURCES]

const CLIENT_ID_USAGE_SOURCES: Readonly<Record<string, TokenUsageSource>> = {
  "ellmgate-webui": TOKEN_USAGE_SOURCES.WEBUI,
  "ellmgate-tui": TOKEN_USAGE_SOURCES.TUI,
  "ellmgate-desktop": TOKEN_USAGE_SOURCES.DESKTOP,
  "ellmgate-vscode": TOKEN_USAGE_SOURCES.VSCODE,
  [CONSOLE_ASSISTANT_CLIENT_ID]: TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT,
  [CONSOLE_CHAT_CLIENT_ID]: TOKEN_USAGE_SOURCES.ADMIN_CHAT,
}

export const CLIENT_TYPE_USAGE_SOURCES: Readonly<Record<string, TokenUsageSource>> = {
  tui: TOKEN_USAGE_SOURCES.TUI,
  desktop: TOKEN_USAGE_SOURCES.DESKTOP,
  vscode: TOKEN_USAGE_SOURCES.VSCODE,
  webui: TOKEN_USAGE_SOURCES.WEBUI,
}

export function usageSourceForClientType(clientType: string | null | undefined): TokenUsageSource | null {
  if (!clientType) return null
  const normalised = clientType.trim().toLowerCase()
  return Object.hasOwn(CLIENT_TYPE_USAGE_SOURCES, normalised) ? CLIENT_TYPE_USAGE_SOURCES[normalised]! : null
}

export function usageSourceForClient(input: {
  clientId: string | null | undefined
  clientType?: string | null | undefined
  integration: boolean
}): TokenUsageSource | null {
  if (input.integration) return TOKEN_USAGE_SOURCES.INTEGRATION
  const fromType = usageSourceForClientType(input.clientType)
  if (fromType) return fromType
  if (!input.clientId) return null
  return Object.hasOwn(CLIENT_ID_USAGE_SOURCES, input.clientId) ? CLIENT_ID_USAGE_SOURCES[input.clientId]! : null
}

const UUID_SESSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isConsoleAssistantUsageSource(source: string | null | undefined): boolean {
  return source === TOKEN_USAGE_SOURCES.CONSOLE_ASSISTANT
}

export function isAdminChatUsageSource(source: string | null | undefined): boolean {
  return source === TOKEN_USAGE_SOURCES.ADMIN_CHAT
}

export function isUuidSessionId(sessionId: string): boolean {
  return UUID_SESSION_PATTERN.test(sessionId)
}

export function isAdminConsoleChatSessionId(sessionId: string, usageSource: string | null | undefined): boolean {
  if (isConsoleAssistantUsageSource(usageSource) || isAdminChatUsageSource(usageSource)) {
    return isUuidSessionId(sessionId)
  }
  return false
}
