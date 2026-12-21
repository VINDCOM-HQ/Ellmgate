import { createMemo, createSignal, type Accessor } from "solid-js"
import type { GatewayChatDelta, ToolApprovalRequested } from "@/api/gateway-client"
import type { PolicyHold } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { redactionNoticeText } from "@/utils/dlp-notice"
import { attachmentsOmittedText } from "@/utils/attachment-notice"
import { policyStopNotice } from "@/utils/policy-turn-notice"
import { TOOLS_UNAVAILABLE_TEXT } from "@/utils/tools-unavailable-notice"
import { budgetNoticeText, noticeOnce, type BudgetNotice } from "@/utils/budget-notice"
import { gatewayChatActivityDetail, gatewayChatActivityLabel, THINKING_PREVIEW_LIMIT, truncateThinkingPreview } from "@/utils/gateway-chat-activity-status"
import { reduceSubagentRuns, type SubagentGatewayEvent, type SubagentRun } from "@/utils/subagent-runs"
import { clearStoredSubagentRuns, writeStoredSubagentRuns } from "@/utils/subagent-runs-storage"
import { STREAMING_ASSISTANT_ID } from "./gateway-chat-rows"

export type TurnThinkingPreview = { text: string; viewKey: string; manualOpen?: boolean }

const COMPLETED_PREVIEW_LIMIT = 32

export type PendingToolApproval = ToolApprovalRequested & { readonly sessionId: string }

export type PolicyStopEvent = {
  readonly sessionId: string
  readonly finishReason: string
  readonly refusalClass: string | null
  readonly policyHold: PolicyHold | null
}

export type GatewayChatStreamOptions = {
  selectedSessionId: Accessor<string | null>
  sending: Accessor<boolean>
  subagentRunsScope: () => string
  setDlpNotice: (notice: string | null) => void
  setCompactionNotice: (notice: string | null) => void
  setBudgetNotice: (notice: string | null) => void
  setAttachmentNotice: (notice: string | null) => void
  setPolicyNotice: (notice: string | null) => void
  notePolicyStop?: (stop: PolicyStopEvent | null) => void
  setToolsNotice: (notice: string | null) => void
  setLivePromptTokens: (tokens: number) => void
}

export function createGatewayChatStream(options: GatewayChatStreamOptions) {
  const {
    selectedSessionId,
    sending,
    subagentRunsScope,
    setDlpNotice,
    setCompactionNotice,
    setBudgetNotice,
    setAttachmentNotice,
    setPolicyNotice,
    notePolicyStop,
    setToolsNotice,
    setLivePromptTokens,
  } = options

  const [seenBudgetNotices, setSeenBudgetNotices] = createSignal<ReadonlySet<string>>(new Set())

  function showBudgetNotice(notice: BudgetNotice): void {
    const once = noticeOnce(seenBudgetNotices(), notice)
    if (!once.show) return
    setSeenBudgetNotices(once.seen)
    setBudgetNotice(budgetNoticeText(notice))
  }

  function persistSubagentRuns(sessionId: string, runs: SubagentRun[]): void {
    writeStoredSubagentRuns(subagentRunsScope(), sessionId, runs)
  }

  const [optimisticUser, setOptimisticUser] = createSignal<{
    sessionId: string
    content: string
    modelId: string
    providerId: string
    agent: string
    attachmentNames: string[]
  } | null>(null)

  const [streamingAssistant, setStreamingAssistant] = createSignal<{
    sessionId: string
    content: string
    modelId: string
    providerId: string
    personaName?: string
  } | null>(null)

  const [streamingReasoning, setStreamingReasoning] = createSignal("")
  const [turnViewKey, setTurnViewKey] = createSignal("")
  const [liveManualOpen, setLiveManualOpen] = createSignal<boolean>()
  const [finishedAssistantId, setFinishedAssistantId] = createSignal<string>()
  const [completedThinking, setCompletedThinking] = createSignal<ReadonlyMap<string, TurnThinkingPreview>>(new Map())

  function thinkingForMessage(messageId: string): TurnThinkingPreview | undefined {
    if (messageId !== STREAMING_ASSISTANT_ID) return completedThinking().get(messageId)
    if (streamingAssistant()?.sessionId !== selectedSessionId()) return undefined
    const text = truncateThinkingPreview(streamingReasoning())
    return text ? { text, viewKey: turnViewKey(), manualOpen: liveManualOpen() } : undefined
  }

  function setThinkingOpen(messageId: string, open: boolean): void {
    if (!thinkingForMessage(messageId)) return
    if (messageId === STREAMING_ASSISTANT_ID) {
      setLiveManualOpen(open)
      const savedId = finishedAssistantId()
      if (!savedId) return
      messageId = savedId
    }
    setCompletedThinking((previous) => {
      const saved = previous.get(messageId)
      if (!saved || saved.manualOpen === open) return previous
      return new Map(previous).set(messageId, { ...saved, manualOpen: open })
    })
  }

  function rememberCompletedThinking(): void {
    const id = finishedAssistantId()
    const preview = thinkingForMessage(STREAMING_ASSISTANT_ID)
    if (!id || !preview) return
    setCompletedThinking((previous) => {
      const next = new Map(previous)
      next.set(id, preview)
      if (next.size > COMPLETED_PREVIEW_LIMIT) {
        const oldest = next.keys().next()
        if (!oldest.done) next.delete(oldest.value)
      }
      return next
    })
  }

  function retainCompletedThinking(available: Set<string>): void {
    setCompletedThinking((previous) => {
      if (Array.from(previous.keys()).every((id) => available.has(id))) return previous
      return new Map(Array.from(previous).filter(([id]) => available.has(id)))
    })
  }

  function forgetCompletedThinking(): void {
    setCompletedThinking(new Map())
  }

  const [subagentRuns, setSubagentRuns] = createSignal<SubagentRun[]>([])
  const [runningTools, setRunningTools] = createSignal<Array<{ id: string; toolName: string }>>([])
  const [pendingApprovals, setPendingApprovals] = createSignal<readonly PendingToolApproval[]>([])

  const activityStatusLabel = createMemo(() => {
    if (!sending()) return null
    const streaming = streamingAssistant()
    const hasStreamingText = (streaming?.content.length ?? 0) > 0
    const hasStreamingReasoning = streamingReasoning().trim().length > 0
    const runningSubagents = subagentRuns().filter((run) => run.status === "running")
    return gatewayChatActivityLabel({
      hasStreamingText,
      hasStreamingReasoning,
      runningSubagents,
      runningTools: runningTools(),
      pendingApprovals: pendingApprovals(),
    })
  })

  const activityStatusDetail = createMemo(() => {
    if (!sending()) return null
    const runningSubagents = subagentRuns().filter((run) => run.status === "running")
    return gatewayChatActivityDetail({
      runningSubagents,
      runningTools: runningTools(),
      pendingApprovals: pendingApprovals(),
    })
  })

  function applySubagentEvent(event: SubagentGatewayEvent): void {
    setSubagentRuns((prev) => {
      const next = reduceSubagentRuns(prev, event)
      const sessionId = selectedSessionId()
      if (sessionId) persistSubagentRuns(sessionId, next)
      return next
    })
  }

  function clearSubagentRuns(): void {
    const sessionId = selectedSessionId()
    setSubagentRuns([])
    if (sessionId) clearStoredSubagentRuns(subagentRunsScope(), sessionId)
  }

  function addPendingApproval(approval: PendingToolApproval): void {
    setPendingApprovals((prev) => (prev.some((p) => p.id === approval.id) ? prev : [...prev, approval]))
  }

  function dismissApproval(id: string): void {
    setPendingApprovals((prev) => (prev.some((p) => p.id === id) ? prev.filter((p) => p.id !== id) : prev))
  }

  function clearTurnNotices(): void {
    setPolicyNotice(null)
    notePolicyStop?.(null)
    setToolsNotice(null)
  }

  function showPolicyStop(
    sessionId: string,
    finishReason: string,
    refusalClass: string | null | undefined,
    policyHold: PolicyHold | null | undefined,
  ): void {
    const notice = policyStopNotice(finishReason, refusalClass)
    if (!notice) return
    setPolicyNotice(notice)
    notePolicyStop?.({
      sessionId,
      finishReason,
      refusalClass: refusalClass ?? null,
      policyHold: policyHold ?? null,
    })
  }

  function finishStreamingTurn(): void {
    setStreamingReasoning("")
    setTurnViewKey("")
    setLiveManualOpen(undefined)
    setFinishedAssistantId(undefined)
    setRunningTools([])
    setPendingApprovals([])
  }

  function handleChatStreamEvent(
    evt: GatewayChatDelta,
    sessionId: string,
    onError: (message: string, code: string | null) => void,
  ): void {
    if (selectedSessionId() !== sessionId) return
    switch (evt.type) {
      case "delta": {
        const current = streamingAssistant()
        if (current && current.sessionId === sessionId) {
          setStreamingAssistant({
            ...current,
            content: current.content + evt.content,
          })
        }
        break
      }
      case "dlpRedaction":
        setDlpNotice(redactionNoticeText(evt.count))
        break
      case "compaction":
        setCompactionNotice(evt.message)
        break
      case "budget_warning":
        showBudgetNotice(evt.notice)
        break
      case "attachmentsOmitted":
        setAttachmentNotice(attachmentsOmittedText(evt.count))
        break
      case "toolsUnavailable":
        setToolsNotice(TOOLS_UNAVAILABLE_TEXT)
        break
      case "reasoning":
        if (streamingAssistant()?.sessionId === sessionId) {
          setStreamingReasoning((prev) => {
            const remaining = THINKING_PREVIEW_LIMIT + 1 - prev.length
            if (remaining === 0) return prev
            const fragment = prev ? evt.thinking : evt.thinking.trimStart()
            const length = Math.min(remaining, fragment.length)
            const units = new Array<number>(length)
            for (let i = 0; i < length; i++) units[i] = fragment.charCodeAt(i)
            return prev + String.fromCharCode(...units)
          })
        }
        break
      case "done":
        showPolicyStop(sessionId, evt.finishReason, evt.refusalClass, evt.policyHold)
        if (
          evt.assistantMessageId && !evt.refusalClass && !evt.policyHold &&
          (evt.finishReason === "stop" || evt.finishReason === "length" || evt.finishReason === "tool_calls")
        ) {
          setFinishedAssistantId(evt.assistantMessageId)
          setPendingApprovals([])
          setRunningTools([])
        } else {
          finishStreamingTurn()
        }
        break
      case "usage":
        if (evt.promptTokens > 0) {
          setLivePromptTokens(evt.promptTokens)
        }
        break
      case "error":
        finishStreamingTurn()
        onError(evt.message, evt.code ?? null)
        break
      case "tool_start":
        setRunningTools((prev) => {
          if (prev.some((t) => t.id === evt.id)) return prev
          return [...prev, { id: evt.id, toolName: evt.toolName }]
        })
        break
      case "tool_end":
        setRunningTools((prev) => prev.filter((t) => t.id !== evt.id))
        break
      case "approval_requested":
        addPendingApproval({
          id: evt.id,
          toolName: evt.toolName,
          serverName: evt.serverName,
          argumentsSummary: evt.argumentsSummary,
          sessionApproval: evt.sessionApproval,
          expiresAt: evt.expiresAt,
          sessionId,
        })
        break
      case "approval_resolved":
        dismissApproval(evt.id)
        break
      case "subagent_start":
      case "subagent_delta":
      case "subagent_done":
      case "subagent_error":
        applySubagentEvent(evt)
        break
      case "provider_retry":
      case "rate_limit":
      case "tool_call":
      case "notice_skipped":
        break
    }
  }

  const [activeController, setActiveController] = createSignal<AbortController | null>(null)

  function abortStreaming(): void {
    const c = activeController()
    if (c && !c.signal.aborted) c.abort()
    setPendingApprovals([])
  }

  return {
    optimisticUser,
    setOptimisticUser,
    streamingAssistant,
    setStreamingAssistant,
    setTurnViewKey,
    thinkingPreview: () => thinkingForMessage(STREAMING_ASSISTANT_ID)?.text ?? "",
    thinkingForMessage,
    setThinkingOpen,
    finishedAssistantId,
    rememberCompletedThinking,
    forgetCompletedThinking,
    retainCompletedThinking,
    subagentRuns,
    setSubagentRuns,
    activityStatusLabel,
    activityStatusDetail,
    clearSubagentRuns,
    clearTurnNotices,
    finishStreamingTurn,
    handleChatStreamEvent,
    pendingApprovals,
    dismissApproval,
    activeController,
    setActiveController,
    abortStreaming,
  }
}
