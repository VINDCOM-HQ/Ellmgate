import type * as vscode from "vscode"
import { fetch as undiciFetch } from "undici"
import type { AgentConnection } from "./agent-server"
import type { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { sessionExpiryCode } from "./session-expiry"
import { parseInventory, unreachableInventory, type McpInventory } from "../mcp/inventory"
import { engineUnreachable, readLaunchGrant, readRefusal, type McpAuthorisationOutcome } from "../mcp/authorisation"
import {
  engineUnreachableRevocation,
  readRevocation,
  readRevocationRefusal,
  type McpRevocationOutcome,
} from "../mcp/revocation"
import type { AgentSummary, ContextRef, EngineFrame, PermissionReply, SessionSummary } from "./protocol"
import { AttachmentRefusedError, attachmentBlock, attachmentsRefusal, type PromptAttachment } from "./attachment-rules"
import type { EngineRequestInit, EngineResponse } from "../session-export/client"
import { deviceKeyRefusalMessage } from "../webview/device-key-refusal"
import {
  ERROR_CODE_HEADER,
  EngineRefusalError,
  engineDataOf,
  engineHeaders,
  engineHeadersWithoutWorkspace,
  engineUrl,
  refusalMessage,
  refusalOf,
} from "./engine-v1"
import { zAgentSession, zBackgroundProcessList, zExecutionStatus } from "@ellmgate-ai/sdk/engine-zod"
import { z } from "zod"
import { parseEventData } from "./engine-events"
import { IDEMPOTENCY_KEY_HEADER, idempotencyKey } from "@ellmgate-ai/sdk/request-id"
import { isEventStream, readSseStream } from "@ellmgate-ai/util/sse"
import {
  composePromptText,
  createdSessionId,
  fileDiffsFrom,
  mainAgentsFrom,
  messagePageFrom,
  parseSlashInvocation,
  engineCommandFrom,
  sessionSummariesFrom,
  type FileDiff,
  type MessagePage,
} from "./agent-wire"

export { composePromptText, mainAgentsFrom, parseSlashInvocation, type FileDiff } from "./agent-wire"
export { parseEventData } from "./engine-events"

export const POLICY_REFUSAL_CODES: ReadonlySet<string> = new Set(["policy_hold", "engine_update_required"])

export type PolicyHold = NonNullable<z.infer<typeof zAgentSession>["policyHold"]>
export type BackgroundProcess = z.infer<typeof zBackgroundProcessList>["data"][number]
export type ExecutionStatus = z.infer<typeof zExecutionStatus>

const EFFECTIVE_SETTINGS_PATH = "/settings/effective"
const ExecutionOfSettings = z.object({ execution: zExecutionStatus })

function turnRefusal(status: number, body: unknown, fallback: string): Error {
  const refusal = refusalOf(status, body)
  if (refusal && POLICY_REFUSAL_CODES.has(refusal.code))
    return new EngineRefusalError(status, refusal.code, refusal.message)
  return new Error(deviceKeyRefusalMessage(body) ?? refusal?.message ?? fallback)
}

export interface AgentBridgeSink {
  onEvent(frame: EngineFrame): void
  onStreamError(message: string): void
  onSessionExpired?(code: Reauthentication.Code): void
  onActiveSession?(sessionId: string): void
}

type RequestInit = NonNullable<Parameters<typeof undiciFetch>[1]>
type AgentRequest = (url: string, init?: RequestInit) => ReturnType<typeof undiciFetch>
type AgentResponse = Awaited<ReturnType<typeof undiciFetch>>

const SSE_RECONNECT_MIN_MS = 500
const SSE_RECONNECT_MAX_MS = 15_000
const SSE_BUFFER_CAP = 1_048_576
const MAX_MESSAGE_PAGES = 50
const JSON_ACCEPT = { Accept: "application/json" }
const JSON_BODY = { Accept: "application/json", "Content-Type": "application/json" }

export class AgentBridge implements vscode.Disposable {
  private _sessionId: string | undefined
  private _streamAbort: AbortController | undefined
  private _disposed = false
  private _reconnectDelayMs = SSE_RECONNECT_MIN_MS

  constructor(
    private readonly connection: AgentConnection,
    private readonly sink: AgentBridgeSink,
    private readonly requestFn: AgentRequest = (url, init) =>
      undiciFetch(url, { ...init, dispatcher: connection.dispatcher }),
  ) {}

  get sessionId(): string | undefined {
    return this._sessionId
  }

  async start(): Promise<void> {
    this.openStream()
  }

  async listSessions(): Promise<SessionSummary[]> {
    const response = await this.get("/sessions", { rootsOnly: "true" })
    return response.ok ? sessionSummariesFrom(await jsonBody(response)) : []
  }

  async listAgents(): Promise<AgentSummary[]> {
    const response = await this.get("/agent-profiles")
    return response.ok ? mainAgentsFrom(await jsonBody(response)) : []
  }

  async loadSession(sessionId: string): Promise<{ messages: MessagePage["data"] }> {
    this._sessionId = sessionId
    return { messages: await this.allMessages(sessionId) }
  }

  private async allMessages(sessionId: string): Promise<MessagePage["data"]> {
    const pages: MessagePage["data"][] = []
    const cursor: { next: string | null } = { next: null }
    for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
      const query: Record<string, string> = cursor.next ? { limit: "500", cursor: cursor.next } : { limit: "500" }
      const response = await this.get(`/sessions/${encodeURIComponent(sessionId)}/messages`, query)
      const body = await jsonBody(response)
      if (!response.ok) throw new Error(refusalMessage(response.status, body, "Failed to load session"))
      const page = messagePageFrom(body)
      if (!page) throw new Error("The engine sent an unexpected message list.")
      pages.unshift(page.data)
      cursor.next = page.nextCursor
      if (!cursor.next) break
    }
    return pages.flat()
  }

  async fetchMcpInventory(): Promise<McpInventory> {
    try {
      const response = await this.get("/mcp-inventory")
      if (!response.ok) return unreachableInventory()
      return parseInventory(engineDataOf(await response.json()))
    } catch {
      return unreachableInventory()
    }
  }

  async beginMcpAuthorisation(name: string): Promise<McpAuthorisationOutcome> {
    try {
      const response = await this.send("POST", `/mcp-servers/${encodeURIComponent(name)}/authorizations`)
      const body = await jsonBody(response)
      if (response.ok) return readLaunchGrant(engineDataOf(body), name, Date.now())
      return readRefusal(response.status, body, response.headers.get(ERROR_CODE_HEADER) ?? undefined)
    } catch {
      return engineUnreachable()
    }
  }

  async revokeMcpCredential(name: string): Promise<McpRevocationOutcome> {
    try {
      const response = await this.send("DELETE", `/mcp-servers/${encodeURIComponent(name)}/credential`)
      if (response.ok) return readRevocation(response.status, name)
      const body = await jsonBody(response)
      return readRevocationRefusal(response.status, body, name, response.headers.get(ERROR_CODE_HEADER) ?? undefined)
    } catch {
      return engineUnreachableRevocation()
    }
  }

  async engineRequest(pathname: string, init: EngineRequestInit): Promise<EngineResponse> {
    const base = init.body === undefined ? JSON_ACCEPT : JSON_BODY
    const once: Record<string, string> = init.idempotent ? { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey() } : {}
    const response = await this.request(engineUrl(this.connection, pathname, init.query), {
      method: init.method,
      headers: engineHeaders(this.connection, { ...base, ...once }),
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
    return { status: response.status, ok: response.ok, json: () => response.json() }
  }

  async ensureSession(): Promise<string> {
    if (this._sessionId) return this._sessionId
    const response = await this.sendOnce("/sessions", {})
    const body = await jsonBody(response)
    if (!response.ok) {
      throw new Error(refusalMessage(response.status, body, `Failed to create session (${response.status})`))
    }
    const sessionId = createdSessionId(body)
    if (!sessionId) throw new Error("The engine sent an unexpected session.")
    this._sessionId = sessionId
    this.sink.onActiveSession?.(sessionId)
    return sessionId
  }

  newSession(): void {
    this._sessionId = undefined
  }

  async submitPrompt(
    text: string,
    context: ContextRef[],
    agent?: string,
    attachments: readonly PromptAttachment[] = [],
  ): Promise<void> {
    const refusal = attachmentsRefusal(attachments)
    if (refusal) throw new AttachmentRefusedError(refusal)
    const slash = attachments.length === 0 ? parseSlashInvocation(text) : undefined
    const engineCommand = slash ? await this.findEngineCommand(slash.name) : undefined
    if (slash && engineCommand) {
      await this.submitCommand(engineCommand, slash.arguments, context, agent)
      return
    }
    const sessionId = await this.ensureSession()
    const prompt = composePromptText(text, context)
    const blocks = [
      ...(prompt.length > 0 || attachments.length === 0 ? [{ type: "text", text: prompt }] : []),
      ...attachments.map(attachmentBlock),
    ]
    const response = await this.sendOnce(`/sessions/${encodeURIComponent(sessionId)}/turns`, {
      blocks,
      ...(agent ? { agent } : {}),
    })
    if (response.ok) return
    throw turnRefusal(response.status, await jsonBody(response), `Prompt failed (${response.status})`)
  }

  private async findEngineCommand(name: string): Promise<string | undefined> {
    try {
      const response = await this.get("/slash-commands")
      return response.ok ? engineCommandFrom(await jsonBody(response), name) : undefined
    } catch {
      return undefined
    }
  }

  private async submitCommand(
    name: string,
    argumentsText: string,
    context: ContextRef[],
    agent?: string,
  ): Promise<void> {
    const sessionId = await this.ensureSession()
    const response = await this.sendOnce(`/sessions/${encodeURIComponent(sessionId)}/commands`, {
      commandName: name,
      arguments: composePromptText(argumentsText, context),
      ...(agent ? { agent } : {}),
    })
    const body = await jsonBody(response)
    if (!response.ok) throw turnRefusal(response.status, body, `Command failed (${response.status})`)
  }

  async submitShell(command: string, agent?: string): Promise<void> {
    const sessionId = await this.ensureSession()
    const chosen = agent ?? (await this.defaultAgent())
    if (!chosen) throw new Error("No agent is available to run the shell command.")
    const response = await this.sendOnce(`/sessions/${encodeURIComponent(sessionId)}/shell-commands`, {
      agent: chosen,
      command,
    })
    const body = await jsonBody(response)
    if (!response.ok) {
      throw turnRefusal(response.status, body, `Shell command failed (${response.status})`)
    }
  }

  private async defaultAgent(): Promise<string | undefined> {
    const agents = await this.listAgents().catch((): AgentSummary[] => [])
    return (agents.find((entry) => entry.isDefault) ?? agents[0])?.name
  }

  async abort(): Promise<void> {
    if (!this._sessionId) return
    await this.send("POST", `/sessions/${encodeURIComponent(this._sessionId)}/turns/current/cancellation`).catch(
      () => undefined,
    )
  }

  async replyPermission(approvalId: string, decision: PermissionReply, message?: string): Promise<void> {
    const response = await this.send("POST", `/approvals/${encodeURIComponent(approvalId)}/decision`, {
      decision,
      ...(message ? { message } : {}),
    })
    if (response.ok) return
    const body = await jsonBody(response)
    throw EngineRefusalError.from(response.status, body, `The engine did not take the decision (${response.status})`)
  }

  async policyHold(sessionId: string): Promise<PolicyHold | null> {
    const response = await this.get(`/sessions/${encodeURIComponent(sessionId)}`)
    if (!response.ok) return null
    const session = zAgentSession.safeParse(engineDataOf(await jsonBody(response)))
    return session.success ? (session.data.policyHold ?? null) : null
  }

  async executionStatus(): Promise<ExecutionStatus | null> {
    const response = await this.request(engineUrl(this.connection, EFFECTIVE_SETTINGS_PATH), {
      headers: engineHeadersWithoutWorkspace(this.connection, JSON_ACCEPT),
    })
    if (!response.ok) return null
    const settings = ExecutionOfSettings.safeParse(engineDataOf(await jsonBody(response)))
    return settings.success ? settings.data.execution : null
  }

  async acknowledgePolicyHold(sessionId: string): Promise<void> {
    const response = await this.send("POST", `/sessions/${encodeURIComponent(sessionId)}/policy-hold/acknowledgement`)
    if (response.ok) return
    throw EngineRefusalError.from(
      response.status,
      await jsonBody(response),
      `The engine did not take it (${response.status})`,
    )
  }

  async listBackgroundProcesses(sessionId: string): Promise<BackgroundProcess[]> {
    const response = await this.get(`/sessions/${encodeURIComponent(sessionId)}/background-processes`)
    if (!response.ok) return []
    const list = zBackgroundProcessList.safeParse(await jsonBody(response))
    return list.success ? list.data.data : []
  }

  async stopBackgroundProcess(sessionId: string, processId: string): Promise<void> {
    const path = `/sessions/${encodeURIComponent(sessionId)}/background-processes/${encodeURIComponent(processId)}`
    const response = await this.send("DELETE", path)
    if (response.ok || response.status === 404) return
    throw EngineRefusalError.from(
      response.status,
      await jsonBody(response),
      `The engine did not stop it (${response.status})`,
    )
  }

  async replyQuestion(questionId: string, answers: string[][]): Promise<void> {
    const response = await this.send("POST", `/questions/${encodeURIComponent(questionId)}/answer`, { answers })
    if (!response.ok) throw new Error(`The engine did not take the answer (${response.status})`)
  }

  async rejectQuestion(questionId: string): Promise<void> {
    const response = await this.send("POST", `/questions/${encodeURIComponent(questionId)}/dismissal`)
    if (!response.ok) throw new Error(`The engine did not take the dismissal (${response.status})`)
  }

  async fetchDiff(messageId: string): Promise<FileDiff[]> {
    if (!this._sessionId) return []
    const response = await this.get(`/sessions/${encodeURIComponent(this._sessionId)}/changes`, { messageId })
    return response.ok ? fileDiffsFrom(await jsonBody(response)) : []
  }

  private get(path: string, query?: Record<string, string>): Promise<AgentResponse> {
    return this.request(engineUrl(this.connection, path, query), {
      headers: engineHeaders(this.connection, JSON_ACCEPT),
    })
  }

  private sendOnce(path: string, body: unknown): Promise<AgentResponse> {
    return this.request(engineUrl(this.connection, path), {
      method: "POST",
      headers: engineHeaders(this.connection, { ...JSON_BODY, [IDEMPOTENCY_KEY_HEADER]: idempotencyKey() }),
      body: JSON.stringify(body),
    })
  }

  private send(method: "POST" | "DELETE", path: string, body?: unknown): Promise<AgentResponse> {
    return this.request(engineUrl(this.connection, path), {
      method,
      headers: engineHeaders(this.connection, body === undefined ? JSON_ACCEPT : JSON_BODY),
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  private async request(url: string, init: RequestInit): Promise<AgentResponse> {
    const response = await this.requestFn(url, init)
    if (response.status === 401) {
      const body = await response
        .clone()
        .text()
        .catch(() => "")
      const code = sessionExpiryCode(response.status, body)
      if (code) this.sink.onSessionExpired?.(code)
    }
    return response
  }

  private openStream(): void {
    this._streamAbort = new AbortController()
    void this.streamLoop(this._streamAbort.signal)
  }

  private async streamLoop(signal: AbortSignal): Promise<void> {
    while (!this._disposed && !signal.aborted) {
      try {
        const response = await this.request(engineUrl(this.connection, "/events"), {
          headers: engineHeaders(this.connection, { Accept: "text/event-stream" }),
          signal,
        })
        if (!response.ok || !response.body) throw new Error(`event stream ${response.status}`)
        if (!isEventStream(response.headers.get("content-type")))
          throw new Error("event stream is not text/event-stream")
        this._reconnectDelayMs = SSE_RECONNECT_MIN_MS
        await this.consumeStream(response.body, signal)
      } catch (error) {
        if (this._disposed || signal.aborted) return
        this.sink.onStreamError(error instanceof Error ? error.message : "event stream error")
      }
      if (this._disposed || signal.aborted) return
      await new Promise((resolve) => setTimeout(resolve, this._reconnectDelayMs))
      this._reconnectDelayMs = Math.min(this._reconnectDelayMs * 2, SSE_RECONNECT_MAX_MS)
    }
  }

  private async consumeStream(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    await readSseStream(
      body,
      (message) => {
        if (signal.aborted) return "stop"
        const parsed = parseEventData(message.data)
        if (parsed) this.sink.onEvent(parsed)
      },
      { maxLineLength: SSE_BUFFER_CAP, maxEventLength: SSE_BUFFER_CAP },
    )
  }

  dispose(): void {
    this._disposed = true
    this._streamAbort?.abort()
  }
}

async function jsonBody(response: AgentResponse): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}
