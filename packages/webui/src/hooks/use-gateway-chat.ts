import { createEffect, createMemo, createResource, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { codeFromError, messageFromError } from "../utils/gateway-error-message"

import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import {
  createGatewayClient,
  type ClientAttachment,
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
import { shouldAbortStreamOnSessionChange } from "@/utils/session-stream-abort"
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

export function useGatewayChat(options: UseGatewayChatOptions) {
  const client: GatewayClient = createGatewayClient({
    baseUrl: options.baseUrl,
    enterprise: options.enterprise,
  })

  const broadcast = createSessionBroadcast(options.enterprise?.state.user.id ?? "anonymous")

  const subagentRunsScope = () => options.enterprise?.state.user.email ?? "anonymous"

  const [selectedSessionId, setSelectedSessionId] = createSignal<string | null>(null)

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
  const [compacting, setCompacting] = createSignal(false)
  const [livePromptTokens, setLivePromptTokens] = createSignal(0)

  createEffect(
    on(selectedSessionId, () => {
      setLivePromptTokens(0)
      setCompactionNotice(null)
      setBudgetNotice(null)
      setAttachmentNotice(null)
      setPolicyNotice(null)
      setToolsNotice(null)
    }),
  )

  const {
    optimisticUser,
    setOptimisticUser,
    streamingAssistant,
    setStreamingAssistant,
    setStreamingReasoning,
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

  const [rawMessages, setRawMessages] = createSignal<GatewayMessage[]>([])

  const [branchLeafOverride, setBranchLeafOverride] = createSignal<string | null>(null)

  const [regenFromId, setRegenFromId] = createSignal<string | null>(null)

  createEffect(
    on(
      selectedSessionId,
      (nextSessionId, prevSessionId) => {
        if (shouldAbortStreamOnSessionChange(prevSessionId ?? null, nextSessionId ?? null)) {
          abortStreaming()
        }
        if (nextSessionId) {
          setSubagentRuns(readStoredSubagentRuns(subagentRunsScope(), nextSessionId))
        } else {
          setSubagentRuns([])
        }
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    abortStreaming()
    broadcast.close()
  })

  const stopListening = broadcast.listen({
    "session.list.changed": () => {
      void sessionsApi.refetch()
    },
  })
  onCleanup(stopListening)

  const [rawSessions, setRawSessions] = createSignal<GatewaySession[]>([])
  const [sessions, sessionsApi] = createResource<ThreadSession[], true>(
    () => true,
    async (): Promise<ThreadSession[]> => {
      try {
        const list = await client.listSessions()
        setFlowError(null)
        setDlpNotice(null)
        setRawSessions(list)
        policyHold.sessionsReloaded()
        return list.map(gatewaySessionToThread)
      } catch (e) {
        setFlowError(messageFromError(e))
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

  const [messages, messagesApi] = createResource<SessionMessageRow[] | undefined, string | null>(
    selectedSessionId,
    async (sessionId) => {
      if (!sessionId) {
        setRawMessages([])
        return undefined
      }
      try {
        const list = await client.listMessages(sessionId)
        setRawMessages(list)
        return list.map((m) => gatewayMessageToRow(m, sessionId))
      } catch (e) {
        setFlowError(messageFromError(e))
        setRawMessages([])
        return []
      }
    },
  )

  const sessionActiveLeaf = createMemo<string | null>(() => {
    const sid = selectedSessionId()
    if (!sid) return null
    return rawSessions().find((x) => x.id === sid)?.activeLeafId ?? null
  })

  const effectiveLeaf = createMemo<string | null>(() => branchLeafOverride() ?? sessionActiveLeaf())

  const branchModel = createMemo(() => buildBranchModel(rawMessages(), effectiveLeaf()))

  function branchNavFor(messageId: string): BranchNav | null {
    return branchModel().nav.get(messageId) ?? null
  }

  const messagesForDisplay: Accessor<SessionMessageRow[] | undefined> = createMemo(() => {
    const sid = selectedSessionId()
    const base: SessionMessageRow[] = messages.latest ?? messages() ?? []
    if (!sid) return base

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

    const optimistic = optimisticUser()
    if (optimistic && optimistic.sessionId === sid) {
      merged.push(
        buildOptimisticUserRow(sid, optimistic.content, optimistic.modelId, optimistic.providerId, optimistic.agent),
      )
    }

    const streaming = streamingAssistant()
    if (streaming && streaming.sessionId === sid) {
      merged.push(buildStreamingAssistantRow(sid, streaming.content, streaming.modelId, streaming.providerId))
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
    setBranchLeafOverride(newLeaf)
    try {
      await client.setActiveLeaf(sessionId, newLeaf)
      broadcast.notify("session.list.changed")
    } catch (e) {
      setFlowError(messageFromError(e))
    } finally {
      try {
        await sessionsApi.refetch()
      } catch {}
      setBranchLeafOverride(null)
    }
  }

  async function refetchSessions(): Promise<void> {
    await sessionsApi.refetch()
  }

  async function refetchMessages(): Promise<void> {
    await messagesApi.refetch()
  }

  async function getAttachmentBlob(messageId: string, attachmentId: string): Promise<Blob> {
    const sid = selectedSessionId()
    if (!sid) throw new Error("no active session")
    return client.getAttachmentBlob(sid, messageId, attachmentId)
  }

  async function createSession(): Promise<string | null> {
    setFlowError(null)
    try {
      const row = await client.createSession({ title: "New chat" })
      await sessionsApi.refetch()
      setSelectedSessionId(row.id)
      await messagesApi.refetch()
      broadcast.notify("session.list.changed")
      return row.id
    } catch (e) {
      setFlowError(messageFromError(e))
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
    })
    setStreamingAssistant({
      sessionId,
      content: "",
      modelId: model.modelId,
      providerId: model.providerId,
    })
    setStreamingReasoning("")

    onCommitted?.()

    const controller = new AbortController()
    setActiveController(controller)

    let errored = false
    let aborted = false
    try {
      await client.chatCompletion(
        sessionId,
        buildTurnRequest({
          modelId: model.modelId,
          text: trimmed,
          agent,
          extras,
          attachments: gatewayAttachments,
          reasoningEffort: interactiveChatReasoningEffort(),
        }),
        (evt) => {
          handleChatStreamEvent(evt, sessionId, (message, code) => {
            errored = true
            setFlowError(message, code)
          })
        },
        controller.signal,
      )
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        aborted = true
      } else {
        errored = true
        setFlowError(messageFromError(e), codeFromError(e))
      }
    } finally {
      setSending(false)
      if (activeController() === controller) setActiveController(null)

      if (aborted) {
        await new Promise<void>((r) => setTimeout(r, 300))
      }

      try {
        await messagesApi.refetch()
        await sessionsApi.refetch()
        broadcast.notify("session.list.changed")
      } catch {
      } finally {
        setOptimisticUser(null)
        setStreamingAssistant(null)
        finishStreamingTurn()
      }
    }

    return !errored
  }

  async function retryByAssistantId(assistantMessageId: string, modelOverride?: string): Promise<void> {
    const sessionId = selectedSessionId()
    if (!sessionId) return
    if (policyHold.refuseSendWhileHeld(sessionId)) return

    const rows = messages.latest ?? messages() ?? []
    const target = rows.find((r) => r.info.id === assistantMessageId && r.info.role === "assistant")
    if (!target) return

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
      providerId: targetProviderId,
    })
    setStreamingReasoning("")

    const controller = new AbortController()
    setActiveController(controller)

    let errored = false
    let aborted = false
    try {
      await client.retryMessage(
        sessionId,
        assistantMessageId,
        (evt) => {
          handleChatStreamEvent(evt, sessionId, (message, code) => {
            errored = true
            setFlowError(message, code)
          })
        },
        controller.signal,
        modelOverride,
      )
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        aborted = true
      } else {
        errored = true
        setFlowError(messageFromError(e), codeFromError(e))
      }
    } finally {
      setSending(false)
      if (activeController() === controller) setActiveController(null)
      if (aborted) {
        await new Promise<void>((r) => setTimeout(r, 300))
      }
      try {
        await messagesApi.refetch()
        await sessionsApi.refetch()
        broadcast.notify("session.list.changed")
      } catch {
      } finally {
        setStreamingAssistant(null)
        setRegenFromId(null)
        finishStreamingTurn()
      }
    }
    void errored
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

    const rows = messages.latest ?? messages() ?? []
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
      providerId: targetProviderId,
    })
    setStreamingReasoning("")

    const controller = new AbortController()
    setActiveController(controller)

    let aborted = false
    try {
      await client.editMessage(
        sessionId,
        userMessageId,
        trimmed,
        (evt) => {
          handleChatStreamEvent(evt, sessionId, (message, code) => {
            setFlowError(message, code)
          })
        },
        controller.signal,
        modelOverride,
      )
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") {
        aborted = true
      } else {
        setFlowError(messageFromError(e), codeFromError(e))
      }
    } finally {
      setSending(false)
      if (activeController() === controller) setActiveController(null)
      if (aborted) {
        await new Promise<void>((r) => setTimeout(r, 300))
      }
      try {
        await messagesApi.refetch()
        await sessionsApi.refetch()
        broadcast.notify("session.list.changed")
      } catch {
      } finally {
        setStreamingAssistant(null)
        setEditOverride(null)
        finishStreamingTurn()
      }
    }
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
    if (!sessionId || !model.modelId) return false
    setCompacting(true)
    setFlowError(null)
    try {
      const result = await client.summarizeSession(sessionId, {
        providerId: model.providerId,
        modelId: model.modelId,
        auto: false,
      })
      if (result.promptTokensAfter && result.promptTokensAfter > 0) {
        setLivePromptTokens(result.promptTokensAfter)
      }
      await messagesApi.refetch()
      return result.compacted
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
    } finally {
      setCompacting(false)
    }
  }

  return {
    sessions,
    selectedSessionId,
    setSelectedSessionId,
    messages,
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
    pendingApprovals,
    dismissApproval,
    decideToolApproval,
  }
}
