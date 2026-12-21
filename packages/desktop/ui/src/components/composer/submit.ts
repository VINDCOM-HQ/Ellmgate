import { createEffect, on, onCleanup, type Accessor } from "solid-js"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useParams } from "@solidjs/router"
import { idempotencyKey, type MessageBlock, type ModelRef, type SessionMessage, timestampOf } from "@ellmgate-ai/sdk"
import { Eid } from "@ellmgate-ai/util/eid"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { useLocale } from "@/context/locale/locale"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useModelNoticeCenter } from "@/context/model-notice-center"
import { useModelCatalog } from "@/context/models/model-catalog"
import {
  useComposerDraft,
  sameDraft,
  type ImageAttachmentPart,
  type MediaAttachmentPart,
  type DraftParts,
} from "@/context/composer/composer-draft"
import type { MemoryDraft } from "@/context/composer/memory-draft"
import type { KeyedContextItem } from "@/context/composer/draft-model"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { pendingHold } from "@/context/policy/policy-outcome"
import { policySignals } from "@/context/policy/policy-signals"
import { refusalCode } from "@/context/policy/refusal-code"
import { buildCommandParts } from "./build-command-parts"
import { buildRequestParts } from "./build-request-parts"
import { setCursorPosition } from "./editor-dom"
import {
  isBlankSubmission,
  matchCustomCommand,
  requestErrorMessage,
  sendBlockNotice,
  type CustomCommandMatch,
} from "./submit-rules"
import { useSubmitTargets, type SubmitTarget } from "./submit-target"
import type { ComposerSendBlock } from "./composer-folder"
import { cancelQueuedPrompt, forgetQueuedPrompt, isWorktreePending, passWorktreeGate } from "./worktree-gate"

type PromptMode = "normal" | "shell"
export type SubmitOptions = { readonly improve?: boolean }
type SyncedCommand = ReturnType<typeof useConversations>["data"]["command"][number]

type PromptSubmitInput = {
  info: Accessor<{ id: string } | undefined>
  imageAttachments: Accessor<ImageAttachmentPart[]>
  mediaAttachments: Accessor<MediaAttachmentPart[]>
  commentCount: Accessor<number>
  mode: Accessor<PromptMode>
  working: Accessor<boolean>
  sendBlock: Accessor<ComposerSendBlock | undefined>
  editor: () => HTMLDivElement | undefined
  queueScroll: () => void
  promptLength: (prompt: DraftParts) => number
  addToHistory: (prompt: DraftParts, mode: PromptMode) => void
  resetHistoryNavigation: () => void
  setMode: (mode: PromptMode) => void
  setPopover: (popover: "at" | "slash" | null) => void
  startInWorktree?: Accessor<string | undefined>
  onWorktreeChoiceCleared?: () => void
  onSubmit?: () => void
  onNeedsAuth?: (providerId: string) => void
}

type Turn = SubmitTarget & {
  sessionId: string
  agent: string
  requestedAgent: string | undefined
  model: ModelRef
  variant: string | undefined
  text: string
  snapshot: DraftParts
  mode: PromptMode
  images: ImageAttachmentPart[]
  media: MediaAttachmentPart[]
  context: KeyedContextItem[]
  sourceDraft: MemoryDraft
  targetDraft: MemoryDraft
  sourceVisible: () => boolean
  targetVisible: () => boolean
  focus: () => void
}

const promptPlainText = (snapshot: DraftParts) =>
  snapshot.map((part) => ("content" in part ? part.content : "")).join("")

const userMessage = (turn: Turn, id: string): SessionMessage => ({
  id,
  role: "user",
  order: 0,
  sessionId: turn.sessionId,
  agent: turn.agent,
  model: turn.model,
  createdAt: timestampOf(Date.now()),
})

const IMPROVEMENT_UNAVAILABLE = "improvement_unavailable"

const hasComment = (item: KeyedContextItem) => Boolean(item.comment?.trim())

export function createPromptSubmit(input: PromptSubmitInput) {
  const route = useParams()
  const workspace = useDirectoryClient()
  const synced = useConversations()
  const turnSetup = useTurnSetup()
  const catalog = useModelCatalog()
  const draft = useComposerDraft()
  const { t } = useLocale()
  const notices = useModelNoticeCenter()
  let mounted = true
  let visit = 0
  createEffect(on(() => [route.dir, route.id], () => { visit++ }, { defer: true }))
  onCleanup(() => { mounted = false })

  const reportFailure = (title: string, error: unknown, sessionId?: string) => {
    if (notices.handleRefusal(error, sessionId)) return
    showToast({ title, description: requestErrorMessage(error, t("shared.state.requestFailed")) })
  }
  const targets = useSubmitTargets(reportFailure)

  const abort = async () => {
    const sessionId = route.id
    if (!sessionId || cancelQueuedPrompt(sessionId)) return
    await workspace.client.cancelTurn({ sessionId }).catch(() => undefined)
  }

  const clearComposer = (turn: Turn) => {
    if (sameDraft(turn.sourceDraft.current(), turn.snapshot)) turn.sourceDraft.clear()
    if (!turn.sourceVisible()) return
    input.setMode("normal")
    input.setPopover(null)
  }

  const putBack = (turn: Turn) => {
    if (turn.targetDraft.dirty()) return
    const caret = input.promptLength(turn.snapshot)
    turn.targetDraft.write(turn.snapshot, caret)
    if (!turn.targetVisible()) return
    input.setMode(turn.mode)
    input.setPopover(null)
    requestAnimationFrame(() => {
      const target = input.editor()
      if (!target || !turn.targetVisible()) return
      target.focus()
      setCursorPosition(target, caret)
      input.queueScroll()
    })
  }

  const markStatus = (turn: Turn, status: "idle" | "busy") => {
    if (turn.directory === workspace.directory)
      synced.set("session_status", turn.sessionId, { sessionId: turn.sessionId, status })
  }

  const showOptimistic = (turn: Turn, messageId: string, blocks: MessageBlock[]) =>
    synced.session.optimistic.add({
      directory: turn.directory,
      sessionId: turn.sessionId,
      message: userMessage(turn, messageId),
      blocks,
    })

  const hideOptimistic = (turn: Turn, messageId: string) =>
    synced.session.optimistic.remove({ directory: turn.directory, sessionId: turn.sessionId, messageId })

  const sendShell = (turn: Turn) => {
    clearComposer(turn)
    turn.focus()
    const { sessionId, agent, model, text: command } = turn
    turn.client
      .runShellCommand({
        "Idempotency-Key": idempotencyKey(),
        sessionId,
        runShellCommandRequest: { agent, model, command },
      })
      .catch((error: unknown) => {
        reportFailure(t("compose.fail.shell"), error, sessionId)
        putBack(turn)
      })
  }

  const sendCommand = (turn: Turn, match: CustomCommandMatch<SyncedCommand>) => {
    const messageId = Eid.mint("message")
    const built = buildCommandParts({
      commandName: match.typedName,
      args: match.args,
      images: turn.images,
      sessionId: turn.sessionId,
      messageId,
    })
    clearComposer(turn)
    showOptimistic(turn, messageId, built.optimisticBlocks)
    turn.focus()
    const request = {
      sessionId: turn.sessionId,
      runSlashCommandRequest: {
        messageId,
        invocationBlockId: built.invocationBlockId,
        commandName: match.command.name,
        arguments: match.args,
        agent: turn.requestedAgent,
        model: `${turn.model.providerId}/${turn.model.modelId}`,
        variant: turn.variant,
        attachments: built.attachments,
      },
    }
    turn.client.runSlashCommand({ ...request, "Idempotency-Key": idempotencyKey() }).catch((error: unknown) => {
      reportFailure(t("compose.fail.command"), error, turn.sessionId)
      hideOptimistic(turn, messageId)
      putBack(turn)
    })
  }

  const reportPromptFailure = (error: unknown, sessionId: string) => {
    if (refusalCode(error) !== IMPROVEMENT_UNAVAILABLE) return reportFailure(t("compose.fail.prompt"), error, sessionId)
    showToast({ tone: "warning", title: t("chat.improve.unavailable.title"), description: t("chat.improve.unavailable.body") })
  }

  const sendPrompt = (turn: Turn, improve: boolean) => {
    const context = turn.context
    const comments = context.filter(hasComment)
    const messageId = Eid.mint("message")
    const built = buildRequestParts({
      prompt: turn.snapshot,
      context,
      images: turn.images,
      media: turn.media,
      text: turn.text,
      sessionId: turn.sessionId,
      messageId,
      sessionDirectory: turn.directory,
    })

    comments.forEach((item) => turn.sourceDraft.removeContext(item.key))
    clearComposer(turn)
    showOptimistic(turn, messageId, built.optimisticBlocks)
    turn.focus()

    const undo = () => {
      hideOptimistic(turn, messageId)
      comments.forEach(({ key: _key, ...item }) => turn.targetDraft.addContext(item))
      putBack(turn)
    }

    const deliver = async () => {
      if (isWorktreePending(turn.directory)) markStatus(turn, "busy")
      const gateOpen = await passWorktreeGate({
        directory: turn.directory,
        sessionId: turn.sessionId,
        timeoutMessage: t("worktrees.preparing"),
        rollback: () => {
          markStatus(turn, "idle")
          undo()
        },
      })
      if (!gateOpen) return
      const { sessionId, requestedAgent, model, variant } = turn
      const request = {
        sessionId,
        sendMessageRequest: { agent: requestedAgent, model, variant, messageId, blocks: built.requestBlocks },
      }
      await (improve
        ? turn.client.startImprovement({ "Idempotency-Key": idempotencyKey(), ...request })
        : turn.client.startTurn({ "Idempotency-Key": idempotencyKey(), ...request }))
    }

    void deliver().catch((error: unknown) => {
      forgetQueuedPrompt(turn.sessionId)
      markStatus(turn, "idle")
      reportPromptFailure(error, turn.sessionId)
      undo()
    })
  }

  const passesSendGate = () => {
    const reason = input.sendBlock()
    if (!reason) return true
    const notice = sendBlockNotice(reason)
    showToast({ title: t(notice.title), description: t(notice.description) })
    return false
  }

  const passesPolicyHold = () => {
    const sessionId = route.id
    const held = sessionId
      ? pendingHold(synced.session.get(sessionId)?.policyHold, policySignals.heldByRefusal(sessionId))
      : undefined
    if (!held) return true
    showToast({ title: t("policy.hold.title"), description: t("policy.hold.sendBlocked") })
    return false
  }

  const chosenModelAndAgent = () => {
    const model = turnSetup.model.current()
    const agent = turnSetup.agent.current()
    if (model && agent) return { model, agent }
    showToast({
      title: t("compose.needsSetup.title"),
      description: t("compose.needsSetup.body"),
    })
    return undefined
  }

  const resolveSession = async (id: string | undefined, sourceVisible: () => boolean) => {
    if (id) return { target: targets.current(), session: input.info() }
    const target = await targets.forNewSession(input.startInWorktree?.(), () => {
      if (sourceVisible()) input.onWorktreeChoiceCleared?.()
    })
    if (!target) return undefined
    return { target, session: await targets.openSession(target) }
  }

  const improvesOnlyPrompts = (improve: boolean, mode: PromptMode, command: unknown) => {
    if (!improve || (mode === "normal" && !command)) return true
    showToast({ title: t("chat.improve.onlyPrompt") })
    return false
  }

  const submit = async (options: SubmitOptions) => {
    const improve = options.improve === true
    const sourceDir = route.dir
    const sourceId = route.id
    const sourceDraft = draft.capture()
    const sourceVisit = visit
    const sourceVisible = () => mounted && visit === sourceVisit && route.dir === sourceDir && route.id === sourceId
    const snapshot = sourceDraft.current()
    const context = [...sourceDraft.items()]
    const text = promptPlainText(snapshot)
    const images = [...input.imageAttachments()]
    const media = [...input.mediaAttachments()]
    const mode = input.mode()

    if (isBlankSubmission({ text, attachments: images.length + media.length, comments: input.commentCount() })) {
      if (input.working()) void abort()
      return
    }
    const command = matchCustomCommand(text, synced.data.command)
    if (!improvesOnlyPrompts(improve, mode, command)) return
    if (!passesPolicyHold()) return
    if (!passesSendGate()) return
    const chosen = chosenModelAndAgent()
    if (!chosen) return
    const providerId = chosen.model.provider.id
    if (catalog.needsAuth(providerId)) return input.onNeedsAuth?.(providerId)

    input.addToHistory(snapshot, mode)
    input.resetHistoryNavigation()

    const requestedAgent = turnSetup.agent.requested()
    const variant = turnSetup.model.variant.current()
    const resolved = await resolveSession(sourceId, sourceVisible)
    if (!resolved?.session) return
    if (sourceVisible()) input.onSubmit?.()

    const targetId = resolved.session.id
    const targetDir = sourceId ? sourceDir! : toBase64Url(resolved.target.directory)
    const turn: Turn = {
      ...resolved.target,
      sessionId: targetId,
      agent: chosen.agent.name,
      requestedAgent,
      model: { modelId: chosen.model.id, providerId },
      variant,
      text,
      snapshot,
      mode,
      images,
      media,
      context,
      sourceDraft,
      targetDraft: sourceId ? sourceDraft : draft.forSession(targetDir, targetId),
      sourceVisible,
      targetVisible: () => mounted && route.dir === targetDir && route.id === targetId,
      focus: () => {
        if (!sourceId && sourceVisible()) targets.focusSession(resolved.target.directory, targetId)
      },
    }

    if (mode === "shell") return sendShell(turn)
    if (command) return sendCommand(turn, command)
    sendPrompt(turn, improve)
  }

  let submitting = false

  const handleSubmit = async (event: Event, options: SubmitOptions = {}) => {
    event.preventDefault()
    if (submitting) return
    submitting = true
    try {
      await submit(options)
    } catch (error) {
      reportFailure(t("compose.fail.prompt"), error)
    } finally {
      submitting = false
    }
  }

  return { abort, handleSubmit }
}
