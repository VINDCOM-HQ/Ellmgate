import { ERROR_CODE_HEADER, errorCodeOf, readErrorResponse } from "@vindcom/platform-core/http/error-body"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { gatewayIdentityHeaders } from "@/utils/client-type"
import { uuidV7 } from "@vindcom/platform-core/http/request-id"
import { bearerFor } from "@vindcom/platform-core/auth/bearer"
import { gatewayAuthHeaders, withoutCallerCredentials } from "@/utils/device-proof"
import { nativeGatewayFrameToDelta } from "@/utils/parse-native-gateway-sse"
import { fetchSse } from "@/utils/sse-fetch"
import type { BudgetNotice } from "@/utils/budget-notice"
import { referencedFailureDelta } from "@/utils/gateway-refusal"
import { fetchFailureEvent } from "@/utils/transport-failure"
import { recordClientEvent } from "@/utils/client-event-reporter"
import { TURN_TERMINAL_EVENTS } from "@vindcom/platform-core/gateway-api/turn-events"
import { resolveGatewayUrl } from "@/api/gateway-url"
import {
  AttachmentView,
  ChatProvider,
  CreateSessionRequest,
  CreateShareRequest,
  FolderView,
  MessageView,
  PolicyHold,
  ProviderRetryStage,
  ReasoningEffort,
  SealedContentPurgeResult,
  SealedContentReport,
  SealedTitle,
  SelectablePersona,
  SessionDownload,
  SessionSummary,
  ShareAccess,
  ShareAudienceEntry,
  ShareAudienceResponse,
  ShareInfo,
  SharePolicyView,
  SharePurpose,
  SharedMessage,
  SharedView,
  SubagentDelta,
  SubagentDone,
  SubagentStarted,
  SummarizeResult,
  ToolApprovalDecision,
  ToolApprovalDecisionKind,
  ToolApprovalOutcome,
  ToolApprovalRequested,
  ToolEnded,
  ToolEventView,
  ToolStarted,
  TurnAttachment,
  TurnRequest,
  TurnUsage,
  UpdateSessionRequest,
  UpdateShareRequest,
} from "@vindcom/platform-core/gateway-api/schemas.gen"
import { dataOf, pageOf } from "@vindcom/platform-core/gateway-api/envelope"
import { z } from "zod"
import { GATEWAY_FAILURE_MESSAGES, isResponseCode } from "@/utils/gateway-failure"
import { errorNameOf, webuiLog } from "@/utils/client-log"

export type GatewaySession = SessionSummary
export type GatewayFolder = FolderView
export type GatewayAttachment = AttachmentView
export type GatewayToolEvent = ToolEventView
export type GatewayMessage = MessageView
export type CreateSessionBody = CreateSessionRequest
export type ClientAttachment = TurnAttachment
export type WireReasoningEffort = ReasoningEffort
export type ChatCompletionBody = TurnRequest
export type SummarizeSessionResult = SummarizeResult
export type GatewaySessionDownload = SessionDownload
export type { SealedContentReport, SealedContentPurgeResult, ChatProvider, SelectablePersona }

export type {
  ShareInfo,
  SharedView,
  SharedMessage,
  ShareAudienceResponse,
  CreateShareRequest,
  SharePurpose,
  ShareAccess,
  ShareAudienceEntry,
  SharePolicyView,
  UpdateShareRequest,
}

export type SharedMessagePage = { readonly data: SharedMessage[]; readonly nextCursor: string | null }

export type GatewayChatDelta =
  | { type: "delta"; content: string }
  | { type: "dlpRedaction"; count: number }
  | { type: "budget_warning"; notice: BudgetNotice }
  | { type: "attachmentsOmitted"; count: number }
  | { type: "toolsUnavailable" }
  | { type: "notice_skipped" }
  | ({ type: "usage" } & TurnUsage)
  | {
      type: "done"
      assistantMessageId?: string
      finishReason: string
      refusalClass?: string | null
      policyHold?: PolicyHold | null
    }
  | { type: "error"; message: string; code?: string }
  | { type: "compaction"; message: string }
  | { type: "provider_retry"; stage: ProviderRetryStage }
  | { type: "rate_limit" }
  | { type: "tool_call"; id: string; name: string }
  | ({ type: "subagent_start" } & SubagentStarted)
  | ({ type: "subagent_delta" } & SubagentDelta)
  | ({ type: "subagent_done" } & SubagentDone)
  | { type: "subagent_error"; id: string; message: string }
  | ({ type: "tool_start" } & ToolStarted)
  | ({ type: "tool_end" } & ToolEnded)
  | { type: "reasoning"; thinking: string }
  | ({ type: "approval_requested" } & ToolApprovalRequested)
  | { type: "approval_resolved"; id: string; outcome: ToolApprovalOutcome }

export type { ToolApprovalDecisionKind, ToolApprovalOutcome, ToolApprovalRequested }

export const ToolApprovalRefusalCode = z.enum(["approval_not_pending", "allow_always_not_permitted"])

export type ToolApprovalRefusalCode = z.infer<typeof ToolApprovalRefusalCode>

export type ToolApprovalDecisionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ToolApprovalRefusalCode }

const APPROVAL_REFUSAL_STATUSES: ReadonlySet<number> = new Set([404, 409])

export function toolApprovalRefusalOf(error: unknown): ToolApprovalRefusalCode | null {
  if (!(error instanceof GatewayRequestError) || !APPROVAL_REFUSAL_STATUSES.has(error.status)) return null
  const code = ToolApprovalRefusalCode.safeParse(error.code)
  return code.success ? code.data : null
}

export type GatewayClientOptions = {
  baseUrl: string
  enterprise: EnterpriseConfigContextValue | undefined
}

export type GatewayClient = {
  listSessions(): Promise<GatewaySession[]>
  createSession(body: CreateSessionBody): Promise<GatewaySession>
  getSession(id: string): Promise<GatewaySession>
  listMessages(sessionId: string): Promise<GatewayMessage[]>
  downloadSession(sessionId: string): Promise<GatewaySessionDownload>
  deleteSession(id: string): Promise<void>
  deleteAllSessions(): Promise<void>
  deleteMessage(sessionId: string, messageId: string): Promise<void>
  renameSession(id: string, title: string): Promise<GatewaySession>
  setActiveLeaf(sessionId: string, messageId: string): Promise<void>
  setArchived(sessionId: string, archived: boolean): Promise<void>
  setSessionFolder(sessionId: string, folderId: string | null): Promise<void>
  listFolders(): Promise<GatewayFolder[]>
  createFolder(name: string): Promise<GatewayFolder>
  renameFolder(folderId: string, name: string): Promise<GatewayFolder>
  deleteFolder(folderId: string): Promise<void>
  createShare(sessionId: string, request: CreateShareRequest): Promise<ShareInfo>
  revokeShare(sessionId: string): Promise<void>
  getShareAccess(sessionId: string): Promise<ShareAccess>
  updateShareAccess(sessionId: string, request: UpdateShareRequest): Promise<ShareAccess>
  getSharePolicy(): Promise<SharePolicyView>
  getShared(shareId: string): Promise<SharedView>
  getSharedMessages(shareId: string, cursor: string | null): Promise<SharedMessagePage>
  getShareAudience(query: string): Promise<ShareAudienceResponse>
  chatCompletion(
    sessionId: string,
    body: ChatCompletionBody,
    onEvent: (evt: GatewayChatDelta) => void,
    signal: AbortSignal,
  ): Promise<void>
  retryMessage(
    sessionId: string,
    messageId: string,
    onEvent: (evt: GatewayChatDelta) => void,
    signal: AbortSignal,
    model?: string,
  ): Promise<void>
  editMessage(
    sessionId: string,
    messageId: string,
    content: string,
    onEvent: (evt: GatewayChatDelta) => void,
    signal: AbortSignal,
    model?: string,
  ): Promise<void>
  listModels(): Promise<ChatProvider[]>
  listPersonas(): Promise<SelectablePersona[]>
  getAttachmentBlob(sessionId: string, messageId: string, attachmentId: string): Promise<Blob>
  sealedContentReport(): Promise<SealedContentReport>
  purgeUnavailableSealedContent(options: {
    sessionIds?: string[]
    purgeAllUnavailable?: boolean
    reason?: string
  }): Promise<SealedContentPurgeResult>
  resealSessionTitle(sessionId: string, title: string): Promise<SealedTitle>
  summarizeSession(
    sessionId: string,
    body: { providerId: string; modelId: string; auto?: boolean },
  ): Promise<SummarizeSessionResult>
  decideToolApproval(
    sessionId: string,
    approvalId: string,
    decision: ToolApprovalDecisionKind,
  ): Promise<ToolApprovalDecisionResult>
  acknowledgePolicyHold(sessionId: string): Promise<void>
  json(path: string, init?: RequestInit): Promise<unknown>
}

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key"

function idempotent(): Record<string, string> {
  return { [IDEMPOTENCY_KEY_HEADER]: uuidV7() }
}

export function createGatewayClient(options: GatewayClientOptions): GatewayClient {
  const base = options.baseUrl.replace(/\/$/, "")

  async function authHeaders(method: string, url: string): Promise<Record<string, string>> {
    const token = options.enterprise ? bearerFor(options.enterprise.state.tokens) : null
    const identity = gatewayIdentityHeaders()
    if (!token) return identity
    return { ...identity, ...(await gatewayAuthHeaders(method, url, token)) }
  }

  async function json(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = withoutCallerCredentials(init.headers)
    const method = (init.method ?? "GET").toUpperCase()
    const url = resolveGatewayUrl(base, path)
    for (const [k, v] of Object.entries(await authHeaders(method, url))) headers.set(k, v)
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json")
    }
    if (!headers.has("accept")) headers.set("accept", "application/json")
    headers.set("cache-control", "no-store")

    const timeoutSignal = AbortSignal.timeout(30_000)
    const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal

    let response: Response
    try {
      response = await fetch(url, { ...init, headers, signal, redirect: "error" })
    } catch (err) {
      webuiLog.warn("gateway request failed before a response", { errorName: errorNameOf(err) })
      const report = fetchFailureEvent(err, init.signal?.aborted === true)
      if (report) recordClientEvent(report)
      throw err
    }
    if (!response.ok) {
      const refusal = await readErrorResponse(response)
      const code = refusal?.error.code ?? errorCodeOf(null, response.headers.get(ERROR_CODE_HEADER))
      const err = new GatewayRequestError(response.status, refusalMessage(response.status, code), code)
      webuiLog[response.status >= 500 ? "error" : "warn"]("gateway request refused", {
        status: response.status,
        code: code ?? "none",
      })
      throw err
    }
    if (response.status === 204) return undefined
    const body: unknown = await response.json()
    return body
  }

  async function parsed<S extends z.ZodType>(schema: S, path: string, init: RequestInit = {}): Promise<z.infer<S>> {
    const body = await json(path, init)
    const result = schema.safeParse(body)
    if (!result.success) {
      throw new GatewayRequestError(502, "the gateway reply does not match its contract", "upstream_failed")
    }
    return result.data
  }

  async function send(path: string, init: RequestInit): Promise<void> {
    await json(path, init)
  }

  async function resource<T>(schema: z.ZodType<T>, path: string, init: RequestInit = {}): Promise<T> {
    return (await parsed(dataOf(schema), path, init)).data
  }

  async function everyPage<S extends z.ZodType>(schema: S, path: string): Promise<z.infer<S>[]> {
    const collected: z.infer<S>[] = []
    let cursor: string | null = null
    do {
      const query: string = cursor ? `?${new URLSearchParams({ cursor }).toString()}` : ""
      const page: { data: z.infer<S>[]; nextCursor: string | null } = await parsed(pageOf(schema), `${path}${query}`)
      collected.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    return collected
  }

  async function wholeTranscript(path: string): Promise<GatewayMessage[]> {
    let includeNames = true
    const readPage = (cursor: string | null) => {
      const params = new URLSearchParams()
      if (cursor) params.set("cursor", cursor)
      if (includeNames) params.set("includePersonaNames", "true")
      return parsed(pageOf(MessageView), params.size ? `${path}?${params}` : path)
    }
    let page
    try {
      page = await readPage(null)
    } catch (error) {
      if (!(error instanceof GatewayRequestError) || error.status !== 400) throw error
      includeNames = false
      page = await readPage(null)
    }
    const pages = [page.data]
    while (page.nextCursor) {
      page = await readPage(page.nextCursor)
      pages.push(page.data)
    }
    return pages.reverse().flat()
  }

  const sessionPath = (id: string) => `/api/v1/sessions/${encodeURIComponent(id)}`

  async function updateSession(id: string, update: z.input<typeof UpdateSessionRequest>): Promise<GatewaySession> {
    return resource(SessionSummary, sessionPath(id), {
      method: "PATCH",
      body: JSON.stringify(UpdateSessionRequest.parse(update)),
    })
  }

  async function decideToolApproval(
    sessionId: string,
    approvalId: string,
    decision: ToolApprovalDecisionKind,
  ): Promise<ToolApprovalDecisionResult> {
    const body = ToolApprovalDecision.parse({ decision })
    try {
      await send(`${sessionPath(sessionId)}/approvals/${encodeURIComponent(approvalId)}/decision`, {
        method: "POST",
        body: JSON.stringify(body),
      })
      return { ok: true }
    } catch (error) {
      const refusal = toolApprovalRefusalOf(error)
      if (refusal) return { ok: false, code: refusal }
      throw error
    }
  }

  return {
    json,
    decideToolApproval,
    acknowledgePolicyHold: (sessionId) =>
      send(`${sessionPath(sessionId)}/policy-hold/acknowledgement`, { method: "POST" }),
    listSessions: () => everyPage(SessionSummary, "/api/v1/sessions"),
    createSession: async (body) =>
      resource(SessionSummary, "/api/v1/sessions", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify(CreateSessionRequest.parse(body)),
      }),
    getSession: (id) => resource(SessionSummary, sessionPath(id)),
    listMessages: (sessionId) => wholeTranscript(`${sessionPath(sessionId)}/messages`),
    downloadSession: (sessionId) => resource(SessionDownload, `${sessionPath(sessionId)}/download`),
    deleteSession: (id) => send(sessionPath(id), { method: "DELETE" }),
    deleteAllSessions: () => send("/api/v1/sessions", { method: "DELETE" }),
    deleteMessage: (sessionId, messageId) =>
      send(`${sessionPath(sessionId)}/messages/${encodeURIComponent(messageId)}`, {
        method: "DELETE",
      }),
    renameSession: (id, title) => updateSession(id, { title }),
    setActiveLeaf: async (sessionId, messageId) => {
      await updateSession(sessionId, { activeLeafId: messageId })
    },
    setArchived: async (sessionId, archived) => {
      await updateSession(sessionId, { archived })
    },
    setSessionFolder: async (sessionId, folderId) => {
      await updateSession(sessionId, { folderId })
    },
    listFolders: () => everyPage(FolderView, "/api/v1/folders"),
    createFolder: (name) =>
      resource(FolderView, "/api/v1/folders", {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify({ name }),
      }),
    renameFolder: (folderId, name) =>
      resource(FolderView, `/api/v1/folders/${encodeURIComponent(folderId)}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    deleteFolder: (folderId) => send(`/api/v1/folders/${encodeURIComponent(folderId)}`, { method: "DELETE" }),
    createShare: (sessionId, request) =>
      resource(ShareInfo, `${sessionPath(sessionId)}/shares`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify(CreateShareRequest.parse(request)),
      }),
    revokeShare: (sessionId) => send(`${sessionPath(sessionId)}/shares`, { method: "DELETE" }),
    getShareAccess: (sessionId) => resource(ShareAccess, `${sessionPath(sessionId)}/shares`),
    updateShareAccess: (sessionId, request) =>
      resource(ShareAccess, `${sessionPath(sessionId)}/shares`, {
        method: "PATCH",
        body: JSON.stringify(UpdateShareRequest.parse(request)),
      }),
    getSharePolicy: () => resource(SharePolicyView, "/api/v1/share-policy"),
    getShared: (shareId) => resource(SharedView, `/api/v1/shares/${encodeURIComponent(shareId)}`),
    getSharedMessages: (shareId, cursor) =>
      parsed(
        pageOf(SharedMessage),
        `/api/v1/shares/${encodeURIComponent(shareId)}/messages${cursor ? `?${new URLSearchParams({ cursor }).toString()}` : ""}`,
      ),
    getShareAudience: (query) =>
      resource(ShareAudienceResponse, `/api/v1/share-audience?${new URLSearchParams({ query }).toString()}`),
    chatCompletion: async (sessionId, body, onEvent, signal) => {
      const url = `${base}${sessionPath(sessionId)}/turns`
      await streamChatSse(
        url,
        {
          method: "POST",
          headers: { ...(await authHeaders("POST", url)), ...idempotent(), "content-type": "application/json" },
          body: JSON.stringify(TurnRequest.parse(body)),
        },
        onEvent,
        signal,
      )
    },
    retryMessage: async (sessionId, messageId, onEvent, signal, model) => {
      const url = `${base}${sessionPath(sessionId)}/messages/${encodeURIComponent(messageId)}/retries`
      await streamChatSse(
        url,
        {
          method: "POST",
          headers: { ...(await authHeaders("POST", url)), ...idempotent(), "content-type": "application/json" },
          body: JSON.stringify(model ? { model } : {}),
        },
        onEvent,
        signal,
      )
    },
    editMessage: async (sessionId, messageId, content, onEvent, signal, model) => {
      const url = `${base}${sessionPath(sessionId)}/messages/${encodeURIComponent(messageId)}/edits`
      await streamChatSse(
        url,
        {
          method: "POST",
          headers: { ...(await authHeaders("POST", url)), ...idempotent(), "content-type": "application/json" },
          body: JSON.stringify(model ? { content, model } : { content }),
        },
        onEvent,
        signal,
      )
    },
    listModels: () => resource(z.array(ChatProvider), "/api/v1/providers"),
    listPersonas: () => resource(z.array(SelectablePersona), "/api/v1/personas"),
    getAttachmentBlob: async (sessionId, messageId, attachmentId) => {
      const url = `${base}${sessionPath(sessionId)}/messages/${encodeURIComponent(
        messageId,
      )}/attachments/${encodeURIComponent(attachmentId)}`
      const headers = new Headers()
      for (const [k, v] of Object.entries(await authHeaders("GET", url))) headers.set(k, v)
      headers.set("accept", "*/*")
      headers.set("cache-control", "no-store")
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000), redirect: "error" })
      if (!response.ok) {
        throw new GatewayRequestError(response.status, genericStatusMessage(response.status))
      }
      return await response.blob()
    },
    sealedContentReport: () => resource(SealedContentReport, "/api/v1/sealed-content/report"),
    purgeUnavailableSealedContent: (options) =>
      resource(SealedContentPurgeResult, "/api/v1/sealed-content/purges", {
        method: "POST",
        body: JSON.stringify({
          sessionIds: options.sessionIds ?? [],
          purgeAllUnavailable: options.purgeAllUnavailable ?? false,
          reason: options.reason,
        }),
      }),
    resealSessionTitle: (sessionId, title) =>
      resource(SealedTitle, `${sessionPath(sessionId)}/sealed-title`, {
        method: "PUT",
        body: JSON.stringify({ title }),
      }),
    summarizeSession: (sessionId, body) =>
      resource(SummarizeResult, `${sessionPath(sessionId)}/summaries`, {
        method: "POST",
        headers: idempotent(),
        body: JSON.stringify(body),
      }),
  }
}

async function streamChatSse(
  url: string,
  init: RequestInit,
  onEvent: (evt: GatewayChatDelta) => void,
  signal: AbortSignal,
): Promise<void> {
  let requestId: string | null = null
  const headers = new Headers(init.headers)
  headers.set("accept", "text/event-stream; assistant-message-id=1")
  await fetchSse(
    url,
    { ...init, headers, redirect: "error" },
    (evt) => onEvent(referencedFailureDelta(nativeGatewayFrameToDelta(evt), requestId)),
    signal,
    {
      terminalEvents: TURN_TERMINAL_EVENTS,
      onRedactionNotice: (count) => onEvent({ type: "dlpRedaction", count }),
      onBudgetWarning: (notice) => onEvent({ type: "budget_warning", notice }),
      onAttachmentsOmitted: (count) => onEvent({ type: "attachmentsOmitted", count }),
      onToolsUnavailable: () => onEvent({ type: "toolsUnavailable" }),
      onRequestId: (id) => {
        requestId = id
      },
    },
  )
}

export class GatewayRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string | null = null,
  ) {
    super(message)
    this.name = "GatewayRequestError"
  }
}

function refusalMessage(status: number, code: string | null): string {
  return code && isResponseCode(code) ? GATEWAY_FAILURE_MESSAGES[code] : genericStatusMessage(status)
}

function genericStatusMessage(status: number): string {
  if (status === 401 || status === 403) return "not authorised"
  if (status === 404) return "not found"
  if (status === 408) return "request timed out"
  if (status === 429) return "too many requests"
  if (status >= 500 && status < 600) return "service unavailable"
  return `request failed (${status})`
}
