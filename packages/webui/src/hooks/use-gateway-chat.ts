import { batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { codeFromError, messageFromError } from "../utils/gateway-error-message"

import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import {
  createGatewayClient,
  type ClientAttachment,
  GatewayRequestError,
  type GatewayChatDelta,
  type GatewayMessage,
  type GatewaySession,
  type GatewayClient,
  type ToolApprovalDecisionKind,
  type ToolApprovalDecisionResult,
} from "@/api/gateway-client"
import type { PromptPartInput } from "@/utils/prompt-attachments"
import type { WebuiPromptExtras } from "@/types/prompt-extras"
import type { ThreadSession } from "@/types/chat-thread"
import { createSessionBroadcast } from "@/utils/session-broadcast"
import {
  chatDownloadErrorMessage,
  downloadTextFile,
  isChatDownloadRefusal,
  sessionDownloadFile,
} from "@/utils/chat-export"
import { buildBranchModel, deepestDescendant, type BranchNav } from "@/utils/branch-tree"
import { interactiveChatReasoningEffort } from "@/utils/interactive-reasoning-effort"
import { clearStoredSubagentRuns, readStoredSubagentRuns } from "@/utils/subagent-runs-storage"
import { createGatewayChatStream, type PendingToolApproval } from "./gateway-chat-stream"
import { createGatewaySessionOrganiser } from "./gateway-session-organiser"
import { createGatewayShareOrganiser } from "./gateway-share-organiser"
import { createGatewayPolicyHold } from "./gateway-policy-hold"
import { buildTurnRequest } from "./gateway-turn-request"
import {
  buildOptimisticUserRow,
  buildStreamingAssistantRow,
  gatewayMessageToRow,
  gatewaySessionToThread,
  patchUserRowContent,
  type SessionMessageRow,
} from "./gateway-chat-rows"

export type UseGatewayChatOptions = {
  baseUrl: string
  enterprise: EnterpriseConfigContextValue | undefined
}

export function useGatewayChat(options: UseGatewayChatOptions, client: GatewayClient = createGatewayClient(options)) {
  const broadcast = createSessionBroadcast(options.enterprise?.state.user.id ?? "anonymous")

  const subagentRunsScope = () => options.enterprise?.state.user.email ?? "anonymous"

  const [selectedSessionId, selectSession] = createSignal<string | null>(null)

  const [flowError, setFlowErrorText] = createSignal<string | null>(null)
  const [flowErrorCode, setFlowErrorCode] = createSignal<string | null>(null)
  function setFlowError(message: string | null, code: string | null = null): void {
    setFlowErrorText(message)
    setFlowErrorCode(code)
  }
  const [dlpNotice, setDlpNotice] = createSignal<string | null>(null)
  const [compactionNotice, setCompactionNotice] = createSignal<string | null>(null)
  const [budgetNotice, setBudgetNotice] = createSignal<string | null>(null)
  const [attachmentNotice, setAttachmentNotice] = createSignal<string | null>(null)
  const [policyNotice, setPolicyNotice] = createSignal<string | null>(null)
  const [toolsNotice, setToolsNotice] = createSignal<string | null>(null)
  const [purgingSealed, setPurgingSealed] = createSignal(false)
  const [sending, setSending] = createSignal(false)
  const [deletingSessionId, setDeletingSessionId] = createSignal<string | null>(null)
  const [typingRevealMessageId, setTypingRevealMessageId] = createSignal<string | null>(null)
  const [compactingSessions, setCompactingSessions] = createSignal<ReadonlySet<string>>(new Set())
  const compacting = () => compactingSessions().has(selectedSessionId() ?? "")
  const [livePromptTokens, setLivePromptTokens] = createSignal(0)

  const {
    optimisticUser,
    setOptimisticUser,
    streamingAssistant,
    setStreamingAssistant,
    thinkingPreview,
    thinkingForMessage,
    setThinkingOpen,
    finishedAssistantId,
    setTurnViewKey,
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
    abortStreaming: abortController,
  } = createGatewayChatStream({
    selectedSessionId,
    sending,
    subagentRunsScope,
    setDlpNotice,
    setCompactionNotice,
    setBudgetNotice,
    setAttachmentNotice,
    setPolicyNotice,
    notePolicyStop: (stop) => policyHold.notePolicyStop(stop),
    setToolsNotice,
    setLivePromptTokens,
  })

  function decideToolApproval(
    approval: PendingToolApproval,
    decision: ToolApprovalDecisionKind,
  ): Promise<ToolApprovalDecisionResult> {
    return client.decideToolApproval(approval.sessionId, approval.id, decision)
  }

  const [editOverride, setEditOverride] = createSignal<{
    sessionId: string
    messageId: string
    content: string
  } | null>(null)

  const [branchLeafOverride, setBranchLeafOverride] = createSignal<string | null>(null)

  const [regenFromId, setRegenFromId] = createSignal<string | null>(null)

  let selectionRevision = 0

  function clearLiveTurn(): void {
    setSending(false)
    setOptimisticUser(null)
    setStreamingAssistant(null)
    setRegenFromId(null)
    setEditOverride(null)
    finishStreamingTurn()
  }

  function abortStreaming(): void {
    abortController()
    clearLiveTurn()
  }

  function setSelectedSessionId(sessionId: string | null): void {
    if (selectedSessionId() === sessionId) return
    selectionRevision++
    batch(() => {
      abortStreaming()
      forgetCompletedThinking()
      setActiveController(null)
      setBranchLeafOverride(null)
      setFlowError(null)
      setDlpNotice(null)
      setLivePromptTokens(0)
      setCompactionNotice(null)
      setBudgetNotice(null)
      setAttachmentNotice(null)
      setPolicyNotice(null)
      setToolsNotice(null)
      setSubagentRuns(sessionId ? readStoredSubagentRuns(subagentRunsScope(), sessionId) : [])
      selectSession(sessionId)
    })
  }

  createEffect(on(
    [() => options.enterprise?.state.user.id, () => options.enterprise?.state.tenant.id],
    () => setSelectedSessionId(null),
    { defer: true },
  ))

  const clearOnPageHide = () => setSelectedSessionId(null)
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", clearOnPageHide)
    onCleanup(() => window.removeEventListener("pagehide", clearOnPageHide))
  }

  onCleanup(() => {
    abortStreaming()
    forgetCompletedThinking()
    setActiveController(null)
    selectionRevision++
    broadcast.close()
  })

  const stopListening = broadcast.listen({
    "session.list.changed": () => {
      void sessionsApi.refetch()
    },
  })
  onCleanup(stopListening)

  const [rawSessions, setRawSessions] = createSignal<GatewaySession[]>([])
  let sessionsRequest = 0
  const [sessions, sessionsApi] = createResource<ThreadSession[], true>(
    () => true,
    async (): Promise<ThreadSession[]> => {
      const request = ++sessionsRequest
      const revision = selectionRevision
      try {
        const list = await client.listSessions()
        if (request === sessionsRequest) {
          setRawSessions(list)
          policyHold.sessionsReloaded()
        }
        return list.map(gatewaySessionToThread)
      } catch (e) {
        if (request === sessionsRequest && revision === selectionRevision) setFlowError(messageFromError(e))
        return []
      }
    },
  )

  const policyHold = createGatewayPolicyHold({
    acknowledge: (sessionId) => client.acknowledgePolicyHold(sessionId),
    rawSessions,
    selectedSessionId,
    refetchSessions: async () => {
      await sessionsApi.refetch()
    },
    setFlowError: (message) => setFlowError(message),
  })

  const {
    foldersList,
    folderIdOf,
    createFolder,
    renameFolder,
    deleteFolder,
    setSessionFolder,
    archivedIds,
    archiveSession,
    renameSession,
  } = createGatewaySessionOrganiser({
    client,
    broadcast,
    rawSessions,
    refetchSessions: () => sessionsApi.refetch(),
    selectedSessionId,
    setSelectedSessionId,
    setFlowError,
  })

  const {
    sharingAllowed,
    downloadAllowed,
    ensureSharePolicy,
    refreshSharePolicy,
    sessionShared,
    shareSession,
    loadShareAudience,
    loadShareAccess,
    updateShareAccess,
    unshareSession,
    loadShared,
  } = createGatewayShareOrganiser({
    client,
    broadcast,
    rawSessions,
    refetchSessions: () => sessionsApi.refetch(),
    setFlowError,
  })

  let historyRequest = 0
  const [history, messagesApi] = createResource(selectedSessionId, async (sessionId) => {
    const revision = selectionRevision
    const request = ++historyRequest
    let raw: GatewayMessage[] = []
    let loaded = false
    try {
      raw = await client.listMessages(sessionId)
      loaded = true
    } catch (e) {
      if (revision === selectionRevision && request === historyRequest) {
        if (e instanceof GatewayRequestError && [401, 403, 404].includes(e.status)) {
          abortStreaming()
          setActiveController(null)
          forgetCompletedThinking()
        }
        setFlowError(messageFromError(e))
      }
    }
    return { sessionId, revision, loaded, raw, rows: raw.map((message) => gatewayMessageToRow(message, sessionId)) }
  })

  const selectedHistory = createMemo(() => {
    const sid = selectedSessionId()
    if (!sid) return undefined
    const snapshot = history.latest
    return snapshot?.sessionId === sid && snapshot.revision === selectionRevision ? snapshot : undefined
  })
  const rawMessages = () => selectedHistory()?.raw ?? []

  const sessionActiveLeaf = createMemo<string | null>(() => {
    const sid = selectedSessionId()
    if (!sid) return null
    return rawSessions().find((x) => x.id === sid)?.activeLeafId ?? null
  })

  const effectiveLeaf = createMemo<string | null>(() => branchLeafOverride() ?? sessionActiveLeaf())

  createEffect(() => {
    const snapshot = selectedHistory()
    if (!snapshot) return
    const savedId = finishedAssistantId()
    const available = new Set(snapshot.raw
      .filter((row) => row.role === "assistant" && !row.sealedContentUnavailable)
      .map((row) => row.id))
    const savedRow = savedId ? snapshot.raw.find((row) => row.id === savedId) : undefined
    const awaitingSavedRow = savedId && !savedRow && (activeController() || effectiveLeaf() === savedId)
    if (snapshot.loaded && awaitingSavedRow) available.add(savedId)
    retainCompletedThinking(available)
    const settled = savedId && !activeController() && (!snapshot.loaded || savedRow || effectiveLeaf() !== savedId)
    if (savedRow?.sealedContentUnavailable || settled) {
      clearLiveTurn()
    }
  })

  const branchModel = createMemo(() => buildBranchModel(rawMessages(), effectiveLeaf()))

  function branchNavFor(messageId: string): BranchNav | null {
    return branchModel().nav.get(messageId) ?? null
  }

  const messagesForDisplay: Accessor<SessionMessageRow[] | undefined> = createMemo(() => {
    const sid = selectedSessionId()
    if (!sid) return undefined
    const base = selectedHistory()?.rows ?? []

    const rowsById = new Map(base.map((r) => [r.info.id, r]))
    const pathIds = branchModel().pathIds
    let merged: SessionMessageRow[] =
      pathIds.length > 0 ? pathIds.map((id) => rowsById.get(id)).filter((r): r is SessionMessageRow => !!r) : [...base]

    const edit = editOverride()
    if (edit && edit.sessionId === sid) {
      const i = merged.findIndex((r) => r.info.id === edit.messageId && r.info.role === "user")
      if (i >= 0) {
        merged = [...merged.slice(0, i), patchUserRowContent(merged[i]!, edit.content)]
      }
    }

    const regen = regenFromId()
    if (regen) {
      const i = merged.findIndex((r) => r.info.id === regen)
      if (i >= 0) merged = merged.slice(0, i)
    }

    const finishedId = finishedAssistantId()
    if (finishedId && merged.some((row) => row.info.role === "assistant" && row.info.id === finishedId)) {
      if (!thinkingPreview() || thinkingForMessage(finishedId)) return merged
      merged = merged.filter((row) => row.info.id !== finishedId)
    }

    const optimistic = optimisticUser()
    if (optimistic && optimistic.sessionId === sid) {
      merged.push(
        buildOptimisticUserRow(
          sid, optimistic.content, optimistic.modelId, optimistic.providerId, optimistic.agent, optimistic.attachmentNames,
        ),
      )
    }

    const streaming = streamingAssistant()
    if (streaming && streaming.sessionId === sid) {
      merged.push(buildStreamingAssistantRow(sid, streaming.content, streaming.modelId, streaming.providerId, streaming.personaName))
    }
    return merged
  })

  async function selectBranch(messageId: string, dir: -1 | 1): Promise<void> {
    const sessionId = selectedSessionId()
    if (!sessionId) return
    const navInfo = branchModel().nav.get(messageId)
    if (!navInfo) return
    const next = navInfo.index + dir
    if (next < 0 || next >= navInfo.count) return
    const siblingId = navInfo.siblings[next]
    if (!siblingId) return
    const newLeaf = deepestDescendant(siblingId, branchModel().children)
    const revision = selectionRevision
    if (finishedAssistantId()) {
      clearLiveTurn()
      setActiveController(null)
    }
    setBranchLeafOverride(newLeaf)
    try {
      await client.setActiveLeaf(sessionId, newLeaf)
      broadcast.notify("session.list.changed")
    } catch (e) {
      if (revision === selectionRevision) setFlowError(messageFromError(e))
    } finally {
      try {
        await sessionsApi.refetch()
      } catch {}
      if (revision === selectionRevision && branchLeafOverride() === newLeaf) setBranchLeafOverride(null)
    }
  }

  async function refetchSessions(): Promise<void> {
    await sessionsApi.refetch()
  }

  async function refetchMessages(): Promise<void> {
    await messagesApi.refetch()
  }

  async function getAttachmentBlob(sessionId: string, messageId: string, attachmentId: string): Promise<Blob> {
    const revision = selectionRevision
    if (sessionId !== selectedSessionId()) throw new Error("no active session")
    const blob = await client.getAttachmentBlob(sessionId, messageId, attachmentId)
    if (revision !== selectionRevision) throw new Error("session changed")
    return blob
  }

  async function createSession(): Promise<string | null> {
    const revision = selectionRevision
    setFlowError(null)
    try {
      const row = await client.createSession({ title: "New chat" })
      await sessionsApi.refetch()
      broadcast.notify("session.list.changed")
      if (revision !== selectionRevision) return null
      setSelectedSessionId(row.id)
      await messagesApi.refetch()
      return selectedSessionId() === row.id ? row.id : null
    } catch (e) {
      if (revision === selectionRevision) setFlowError(messageFromError(e))
      return null
    }
  }

  async function deleteSession(sessionId: string): Promise<void> {
    setFlowError(null)
    setDeletingSessionId(sessionId)
    try {
      await client.deleteSession(sessionId)
      clearStoredSubagentRuns(subagentRunsScope(), sessionId)
      if (selectedSessionId() === sessionId) setSelectedSessionId(null)
      await sessionsApi.refetch()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    } finally {
      setDeletingSessionId(null)
    }
  }

  let turnRevision = 0
  type TurnEventHandler = (event: GatewayChatDelta) => void

  async function runTurn(
    sessionId: string,
    request: (handleEvent: TurnEventHandler, signal: AbortSignal) => Promise<void>,
  ): Promise<boolean> {
    turnRevision++
    setTurnViewKey(`thinking-turn-${turnRevision}`)
    const controller = new AbortController()
    setActiveController(controller)
    const ownsTurn = () => selectedSessionId() === sessionId && activeController() === controller
    const acceptsEvents = () => ownsTurn() && !controller.signal.aborted
    let failed = false
    try {
      await request((event) => {
        if (failed || !acceptsEvents()) return
        handleChatStreamEvent(event, sessionId, (message, code) => {
          failed = true
          setFlowError(message, code)
        })
      }, controller.signal)
      if (!failed && acceptsEvents()) rememberCompletedThinking()
    } catch (e) {
      failed = true
      if (acceptsEvents()) {
        finishStreamingTurn()
        setFlowError(messageFromError(e), codeFromError(e))
      }
    }
    if (controller.signal.aborted && ownsTurn()) {
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
    }
    if (!ownsTurn()) return false
    try {
      await messagesApi.refetch()
      if (ownsTurn()) {
        await sessionsApi.refetch()
        broadcast.notify("session.list.changed")
      }
    } finally {
      if (ownsTurn()) {
        batch(() => {
          const savedId = finishedAssistantId()
          const awaitingSavedRow = !failed && !controller.signal.aborted && selectedHistory()?.loaded &&
            savedId && effectiveLeaf() === savedId && thinkingForMessage(savedId) && !rawMessages().some((row) => row.id === savedId && row.role === "assistant")
          if (awaitingSavedRow) setSending(false)
          else clearLiveTurn()
          setActiveController(null)
        })
      } else {
        failed = true
      }
    }
    return !failed && !controller.signal.aborted
  }

  async function sendPrompt(
    text: string,
    model: { providerId: string; modelId: string } | undefined,
    agent: string | undefined,
    extraParts: PromptPartInput[] = [],
    _attachmentNames: string[] = [],
    extras?: WebuiPromptExtras,
    onCommitted?: () => void,
  ): Promise<boolean> {
    const sessionId = selectedSessionId()
    if (!sessionId) return false

    const gatewayAttachments: ClientAttachment[] = []
    let extraText = ""
    for (const part of extraParts) {
      if (part.type === "text" && typeof part.text === "string") {
        if (extraText.length > 0) extraText += "\n\n"
        extraText += part.text
      } else if (part.type === "file" && typeof part.url === "string") {
        const dataUrl = part.url
        const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl)
        if (m) {
          gatewayAttachments.push({
            filename: part.filename ?? "attachment",
            mimeType: m[1]!.toLowerCase(),
            dataBase64: m[2]!,
          })
        }
      }
    }
    const composedText = extraText.length > 0 ? `${text.trim()}\n\n${extraText}` : text.trim()
    const trimmed = composedText
    if (!trimmed && gatewayAttachments.length === 0) return false
    if (policyHold.refuseSendWhileHeld(sessionId)) return false
    if (!model || !model.modelId) {
      setFlowError("Select a model before sending.")
      return false
    }

    abortStreaming()

    setFlowError(null)
    clearTurnNotices()
    clearSubagentRuns()
    setSending(true)
    setOptimisticUser({
      sessionId,
      content: trimmed,
      modelId: model.modelId,
      providerId: model.providerId,
      agent: agent ?? "",
      attachmentNames: gatewayAttachments.map((attachment) => attachment.filename),
    })
    setStreamingAssistant({
      sessionId,
      personaName: agent,
      content: "",
      modelId: model.modelId,
      providerId: model.providerId,
    })
    return runTurn(sessionId, (handleEvent, signal) => {
      onCommitted?.()
      return client.chatCompletion(
        sessionId,
        buildTurnRequest({
          modelId: model.modelId,
          text: trimmed,
          agent,
          extras,
          attachments: gatewayAttachments,
          reasoningEffort: interactiveChatReasoningEffort(),
        }),
        handleEvent,
        signal,
      )
    })
  }

  async function retryByAssistantId(assistantMessageId: string, modelOverride?: string): Promise<void> {
    const sessionId = selectedSessionId()
    if (!sessionId) return
    if (policyHold.refuseSendWhileHeld(sessionId)) return

    const rows = selectedHistory()?.rows ?? []
    const target = rows.find((r) => r.info.id === assistantMessageId && r.info.role === "assistant")
    if (!target) return

    const raw = rawMessages()
    const parentId = raw.find((message) => message.id === assistantMessageId)?.parentId
    const requestedPersona = raw.find((message) => message.id === parentId && message.role === "user")?.personaName
    const targetModelId = target.info.role === "assistant" ? target.info.modelId : ""
    const targetProviderId = target.info.role === "assistant" ? target.info.providerId : ""
    const effectiveModelId = modelOverride && modelOverride.length > 0 ? modelOverride : targetModelId

    abortStreaming()
    setFlowError(null)
    clearTurnNotices()
    clearSubagentRuns()
    setSending(true)
    setRegenFromId(assistantMessageId)
    setStreamingAssistant({
      sessionId,
      content: "",
      modelId: effectiveModelId,
      personaName: requestedPersona ?? undefined,
      providerId: targetProviderId,
    })
    await runTurn(sessionId, (handleEvent, signal) =>
      client.retryMessage(sessionId, assistantMessageId, handleEvent, signal, modelOverride),
    )
  }

  async function exportSession(sessionId: string): Promise<void> {
    setFlowError(null)
    try {
      const file = sessionDownloadFile(await client.downloadSession(sessionId))
      downloadTextFile(file.filename, file.content, file.mime)
    } catch (e) {
      if (isChatDownloadRefusal(e)) refreshSharePolicy()
      setFlowError(chatDownloadErrorMessage(e))
    }
  }

  async function deleteMessage(messageId: string): Promise<void> {
    const sessionId = selectedSessionId()
    if (!sessionId) return
    setFlowError(null)
    try {
      await client.deleteMessage(sessionId, messageId)
      await messagesApi.refetch()
      await sessionsApi.refetch()
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    }
  }

  async function resendUserMessage(userMessageId: string): Promise<void> {
    const path = branchModel().pathIds
    const i = path.indexOf(userMessageId)
    if (i < 0) return
    const childId = path[i + 1]
    if (!childId) return
    const child = rawMessages().find((m) => m.id === childId)
    if (!child || child.role !== "assistant") return
    await retryByAssistantId(childId)
  }

  async function retryAssistantMessage(assistantMessageId: string, modelOverride?: string): Promise<void> {
    await retryByAssistantId(assistantMessageId, modelOverride)
  }

  async function editUserMessage(userMessageId: string, newContent: string, modelOverride?: string): Promise<void> {
    const sessionId = selectedSessionId()
    if (!sessionId) return
    const trimmed = newContent.trim()
    if (!trimmed) return
    if (policyHold.refuseSendWhileHeld(sessionId)) return

    const rows = selectedHistory()?.rows ?? []
    const target = rows.find((r) => r.info.id === userMessageId && r.info.role === "user")
    if (!target) return

    const targetModelId = target.info.role === "user" ? (target.info.model?.modelId ?? "") : ""
    const targetProviderId = target.info.role === "user" ? (target.info.model?.providerId ?? "") : ""
    const effectiveModelId = modelOverride && modelOverride.length > 0 ? modelOverride : targetModelId

    abortStreaming()
    setFlowError(null)
    clearTurnNotices()
    clearSubagentRuns()
    setSending(true)
    setEditOverride({ sessionId, messageId: userMessageId, content: trimmed })
    setStreamingAssistant({
      sessionId,
      content: "",
      modelId: effectiveModelId,
      personaName: target.info.role === "user" ? target.info.agent : undefined,
      providerId: targetProviderId,
    })
    await runTurn(sessionId, (handleEvent, signal) =>
      client.editMessage(sessionId, userMessageId, trimmed, handleEvent, signal, modelOverride),
    )
  }

  function clearTypingReveal(): void {
    setTypingRevealMessageId(null)
  }

  function sessionSealedUnavailable(sessionId: string): boolean {
    return rawSessions().some((s) => s.id === sessionId && s.sealedContentUnavailable === true)
  }

  function messageSealedUnavailable(messageId: string): boolean {
    return rawMessages().some((m) => m.id === messageId && m.sealedContentUnavailable === true)
  }

  const sealedUnavailableSessionCount = createMemo(
    () => rawSessions().filter((s) => s.sealedContentUnavailable === true).length,
  )

  async function purgeUnavailableSessions(): Promise<void> {
    if (sealedUnavailableSessionCount() === 0) return
    setPurgingSealed(true)
    setFlowError(null)
    try {
      await client.purgeUnavailableSealedContent({
        purgeAllUnavailable: true,
        reason: "user_purge_unreadable",
      })
      await sessionsApi.refetch()
      broadcast.notify("session.list.changed")
      if (selectedSessionId()) {
        await messagesApi.refetch()
      }
    } catch (e) {
      setFlowError(messageFromError(e))
    } finally {
      setPurgingSealed(false)
    }
  }

  async function resealSessionTitle(sessionId: string, title: string): Promise<void> {
    await client.resealSessionTitle(sessionId, title)
    await sessionsApi.refetch()
    broadcast.notify("session.list.changed")
  }

  async function summarizeSession(model: { providerId: string; modelId: string }): Promise<boolean> {
    const sessionId = selectedSessionId()
    if (!sessionId || !model.modelId || compacting() || sending()) return false
    const revision = selectionRevision
    const startingTurn = turnRevision
    setCompactingSessions((ids) => new Set([...ids, sessionId]))
    setFlowError(null)
    try {
      const result = await client.summarizeSession(sessionId, {
        providerId: model.providerId,
        modelId: model.modelId,
        auto: false,
      })
      if (revision !== selectionRevision) return result.compacted
      setCompactionNotice(result.compacted ? "Older messages were replaced with a summary." : "No messages were replaced.")
      if (result.compacted && result.promptTokensAfter != null && startingTurn === turnRevision) {
        setLivePromptTokens(result.promptTokensAfter)
      }
      await messagesApi.refetch()
      return result.compacted
    } catch (e) {
      if (revision === selectionRevision) setFlowError(messageFromError(e))
      return false
    } finally {
      setCompactingSessions((ids) => {
        const next = new Set(ids)
        next.delete(sessionId)
        return next
      })
    }
  }

  return {
    sessions,
    selectedSessionId,
    setSelectedSessionId,
    messages: {
      get state() { return history.state },
      get loading() { return history.loading },
    },
    messagesForDisplay,
    refetchMessages,
    getAttachmentBlob,
    refetchSessions,
    createSession,
    deleteSession,
    deleteMessage,
    renameSession,
    archiveSession,
    archivedIds,
    foldersList,
    folderIdOf,
    createFolder,
    renameFolder,
    deleteFolder,
    setSessionFolder,
    sharingAllowed,
    downloadAllowed,
    ensureSharePolicy,
    sessionShared,
    shareSession,
    loadShareAudience,
    loadShareAccess,
    updateShareAccess,
    unshareSession,
    loadShared,
    exportSession,
    sendPrompt,
    resendUserMessage,
    retryAssistantMessage,
    editUserMessage,
    branchNavFor,
    selectBranch,
    sending,
    deletingSessionId,
    flowError,
    flowErrorCode,
    dlpNotice,
    compactionNotice,
    budgetNotice,
    attachmentNotice,
    policyNotice,
    policyStop: policyHold.policyStop,
    policyHeld: policyHold.policyHeld,
    acknowledgingPolicyHold: policyHold.acknowledgingPolicyHold,
    acknowledgePolicyHoldIfHeld: policyHold.acknowledgeIfHeld,
    toolsNotice,
    setFlowError,
    typingRevealMessageId,
    clearTypingReveal,
    abortStreaming,
    sessionSealedUnavailable,
    messageSealedUnavailable,
    sealedUnavailableSessionCount,
    purgeUnavailableSessions,
    resealSessionTitle,
    purgingSealed,
    compacting,
    livePromptTokens,
    summarizeSession,
    subagentRuns,
    activityStatusLabel,
    activityStatusDetail,
    thinkingPreview,
    thinkingForMessage,
    setThinkingOpen,
    pendingApprovals,
    dismissApproval,
    decideToolApproval,
  }
}
