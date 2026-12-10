import type { Accessor } from "solid-js"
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
  type ImageAttachmentPart,
  type MediaAttachmentPart,
  type DraftParts,
} from "@/context/composer/composer-draft"
import type { KeyedContextItem } from "@/context/composer/draft-model"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { pendingHold } from "@/context/policy/policy-outcome"
import { policySignals } from "@/context/policy/policy-signals"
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

  const clearComposer = () => {
    draft.reset()
    input.setMode("normal")
    input.setPopover(null)
  }

  const putBack = (turn: Turn) => {
    const caret = input.promptLength(turn.snapshot)
    draft.set(turn.snapshot, caret)
    input.setMode(turn.mode)
    input.setPopover(null)
    requestAnimationFrame(() => {
      const target = input.editor()
      if (!target) return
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
    clearComposer()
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
    clearComposer()
    showOptimistic(turn, messageId, built.optimisticBlocks)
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

  const sendPrompt = (turn: Turn) => {
    const context = [...draft.context.items()]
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

    comments.forEach((item) => draft.context.remove(item.key))
    clearComposer()
    showOptimistic(turn, messageId, built.optimisticBlocks)

    const undo = () => {
      hideOptimistic(turn, messageId)
      comments.forEach(({ key: _key, ...item }) => draft.context.add(item))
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
      await turn.client.startTurn({
        "Idempotency-Key": idempotencyKey(),
        sessionId,
        sendMessageRequest: { agent: requestedAgent, model, variant, messageId, blocks: built.requestBlocks },
      })
    }

    void deliver().catch((error: unknown) => {
      forgetQueuedPrompt(turn.sessionId)
      markStatus(turn, "idle")
      reportFailure(t("compose.fail.prompt"), error, turn.sessionId)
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

  const resolveSession = async () => {
    if (route.id) return { target: targets.current(), session: input.info() }
    const target = await targets.forNewSession(input.startInWorktree?.(), input.onWorktreeChoiceCleared)
    if (!target) return undefined
    return { target, session: input.info() ?? (await targets.openSession(target)) }
  }

  const submit = async () => {
    const snapshot = draft.current()
    const text = promptPlainText(snapshot)
    const images = [...input.imageAttachments()]
    const media = [...input.mediaAttachments()]
    const mode = input.mode()

    if (isBlankSubmission({ text, attachments: images.length + media.length, comments: input.commentCount() })) {
      if (input.working()) void abort()
      return
    }
    if (!passesPolicyHold()) return
    if (!passesSendGate()) return
    const chosen = chosenModelAndAgent()
    if (!chosen) return
    const providerId = chosen.model.provider.id
    if (catalog.needsAuth(providerId)) return input.onNeedsAuth?.(providerId)

    input.addToHistory(snapshot, mode)
    input.resetHistoryNavigation()

    const resolved = await resolveSession()
    if (!resolved?.session) return
    input.onSubmit?.()

    const turn: Turn = {
      ...resolved.target,
      sessionId: resolved.session.id,
      agent: chosen.agent.name,
      requestedAgent: turnSetup.agent.requested(),
      model: { modelId: chosen.model.id, providerId },
      variant: turnSetup.model.variant.current(),
      text,
      snapshot,
      mode,
      images,
      media,
    }

    if (mode === "shell") return sendShell(turn)
    const command = matchCustomCommand(text, synced.data.command)
    if (command) return sendCommand(turn, command)
    sendPrompt(turn)
  }

  let submitting = false

  const handleSubmit = async (event: Event) => {
    event.preventDefault()
    if (submitting) return
    submitting = true
    try {
      await submit()
    } catch (error) {
      reportFailure(t("compose.fail.prompt"), error)
    } finally {
      submitting = false
    }
  }

  return { abort, handleSubmit }
}
