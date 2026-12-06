export type AlertAction = "fire" | "resolve" | "suppress"

export interface ObservabilityAlertsEngine {
  exceedsThreshold(value: number, threshold: number): boolean
  cooldownWindowMs(cooldownMinutes: number): number
  decideAlertAction(value: number, threshold: number, hasOpenFiringWithinCooldown: boolean): AlertAction
}

export interface ExploreMatchedUser {
  id: string
  idpUserId: string
  entraObjectId: string
}

export interface ObservabilityExploreEngine {
  exploreEmailPattern(query: string): string
  isExploreUuid(value: string): boolean
  extractExploreActorIds(users: ReadonlyArray<ExploreMatchedUser>): string[]
}

export interface LogQuery {
  serviceName?: string
  level?: string
  traceId?: string
  sessionId?: string
  requestId?: string
  query?: string
  days: number
  cursor?: string
  limit: number
}

export interface ObservabilityLogsEngine {
  parseLogQuery(searchParams: URLSearchParams): LogQuery
}

export interface SiemWebhookDelivery {
  readonly webhookUrl: string
  readonly payload: string
  readonly batchId: string
  readonly signingSecret: string
}

export interface SiemExportEngineModule {
  postSiemExportWebhook(delivery: SiemWebhookDelivery): Promise<void>
}

export type SessionTypeFilter =
  | "webui"
  | "console_assistant"
  | "tui"
  | "desktop"
  | "vscode"
  | "cli"
  | "integration"
  | "unknown"

export type SessionSortFilter = "last_active" | "tokens" | "cost" | "errors" | "requests"

export interface SessionObservabilityQuery {
  limit: number
  days: number
  q?: string
  userId?: string
  model?: string
  sessionType?: SessionTypeFilter
  hasErrors?: true
  hasToolCalls?: true
  sort: SessionSortFilter
}

export type GatewayChatErrorAction =
  | "gateway.chat.error"
  | "gateway.chat.cancelled"
  | "gateway.chat.policy_denied"
  | "gateway.chat.quota_exceeded"

export interface SessionObservabilityEngine {
  readonly GATEWAY_CHAT_ERROR_ACTIONS: readonly GatewayChatErrorAction[]
  isGatewayChatErrorAction(action: string): action is GatewayChatErrorAction
  isPepToolCallAction(action: string): boolean
  isPepToolDeniedAction(action: string): boolean
  isAssistantToolCallAction(action: string): boolean
  isAssistantToolDeniedAction(action: string): boolean
  isAssistantMessageErrorAction(action: string): boolean
  sumLlmToolCallCount(audits: ReadonlyArray<{ action: string; details?: Record<string, unknown> | null }>): number
  countDistinctGatewayChatErrors(audits: ReadonlyArray<{ action: string; resourceId?: string | null }>): number
  parseSessionObservabilityQuery(searchParams: URLSearchParams): SessionObservabilityQuery
}
