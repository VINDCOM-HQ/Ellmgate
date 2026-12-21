import { createMemo } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useActions } from "@/context/actions/actions"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useLocale } from "@/context/locale/locale"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useComposerDraft } from "@/context/composer/composer-draft"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { PaletteDialog } from "@/components/command-palette/palette-dialog"
import { ModelChooserDialog } from "@/components/model-picker/model-chooser"
import { PreferencesDialog } from "@/components/settings/preferences-dialog"
import { BranchPickerDialog } from "@/components/session-fork/branch-picker"
import { DialogTasks } from "@/components/dialog-tasks"
import { DialogKillAgents } from "@/components/dialog-kill-agents"
import { DialogShareSession, sessionExportsEnabled } from "@/components/session-export"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { draftFromMessageBlocks } from "@/utils/message-draft"
import { turnAfter, turnsBefore } from "@/pages/chat/turn-window"
import { idempotencyKey, type PromptMessage } from "@ellmgate-ai/sdk"
import { combineCommandSections } from "@/pages/chat/helpers"
import { pickedFileContext } from "@/pages/chat/session-command-helpers"
import { SessionPanePicker } from "@/pages/chat/session-pane-picker"
import { paneCandidates } from "@/pages/chat/pane-list"
import { DEFAULT_KEYBINDS } from "@/context/actions/default-keybinds"

export const useSessionCommands = (input: {
  actionRegistry: ReturnType<typeof useActions>
  dialog: ReturnType<typeof useModalStack>
  i18n: ReturnType<typeof useLocale>
  turnSetup: ReturnType<typeof useTurnSetup>
  composerDraft: ReturnType<typeof useComposerDraft>
  dirClient: ReturnType<typeof useDirectoryClient>
  conversations: ReturnType<typeof useConversations>
  params: ReturnType<typeof useParams>
  navigate: ReturnType<typeof useNavigate>
  info: () => { rewind?: { messageId?: string } } | undefined
  status: () => { status: string }
  userMessages: () => PromptMessage[]
  visibleUserMessages: () => PromptMessage[]
  activeMessage: () => PromptMessage | undefined
  navigateMessageByOffset: (offset: number) => void
  setExpanded: (id: string, fn: (open: boolean | undefined) => boolean) => void
  setActiveMessage: (message: PromptMessage | undefined) => void
}) => {
  const sessionCommands = createMemo(() => [
    {
      id: "chat:start",
      title: input.i18n.t("run.chat.start"),
      category: input.i18n.t("run.group.chat"),
      keybind: DEFAULT_KEYBINDS["chat:start"],
      slash: "new",
      onSelect: () => input.navigate(`/${input.params.dir}/session`),
    },
    {
      id: "chat:open-pane",
      title: input.i18n.t("run.chat.openBeside"),
      description: input.i18n.t("run.chat.openBeside.hint"),
      category: input.i18n.t("run.group.chat"),
      onSelect: async () => {
        const { openSessionInPane } = await import("@/utils/session-panes")
        const sessions = paneCandidates(input.conversations.data.session, input.params.id)
        input.dialog.open(() => (
          <SessionPanePicker
            heading={input.i18n.t("run.chat.openBeside")}
            sessions={sessions}
            onPick={(sessionId) => {
              openSessionInPane(sessionId)
              input.dialog.dismiss()
            }}
          />
        ))
      },
    },
  ])

  const fileCommands = createMemo(() => [
    {
      id: "files:find",
      title: input.i18n.t("run.file.find"),
      description: input.i18n.t("finder.input"),
      category: input.i18n.t("run.group.file"),
      keybind: DEFAULT_KEYBINDS["files:find"],
      slash: "open",
      onSelect: () =>
        input.dialog.open(() => (
          <PaletteDialog onOpenFile={(path) => input.composerDraft.context.add(pickedFileContext(path))} />
        )),
    },
  ])

  const viewCommands = createMemo(() => [
    {
      id: "timeline:steps",
      title: input.i18n.t("run.view.steps"),
      description: input.i18n.t("run.view.steps.hint"),
      category: input.i18n.t("run.group.view"),
      keybind: DEFAULT_KEYBINDS["timeline:steps"],
      slash: "steps",
      disabled: !input.params.id,
      onSelect: () => {
        const msg = input.activeMessage()
        if (!msg) return
        input.setExpanded(msg.id, (open: boolean | undefined) => !open)
      },
    },
  ])

  const messageCommands = createMemo(() => [
    {
      id: "timeline:prev",
      title: input.i18n.t("run.timeline.up"),
      description: input.i18n.t("run.timeline.up.hint"),
      category: input.i18n.t("run.group.chat"),
      keybind: DEFAULT_KEYBINDS["timeline:prev"],
      disabled: !input.params.id,
      onSelect: () => input.navigateMessageByOffset(-1),
    },
    {
      id: "timeline:next",
      title: input.i18n.t("run.timeline.down"),
      description: input.i18n.t("run.timeline.down.hint"),
      category: input.i18n.t("run.group.chat"),
      keybind: DEFAULT_KEYBINDS["timeline:next"],
      disabled: !input.params.id,
      onSelect: () => input.navigateMessageByOffset(1),
    },
  ])

  const agentCommands = createMemo(() => [
    {
      id: "model:pick",
      title: input.i18n.t("run.model.pick"),
      description: input.i18n.t("run.model.pick.hint"),
      category: input.i18n.t("run.group.model"),
      keybind: DEFAULT_KEYBINDS["model:pick"],
      slash: "model",
      onSelect: () => input.dialog.open(() => <ModelChooserDialog />),
    },
    {
      id: "tools:servers",
      title: input.i18n.t("run.mcp.switch"),
      description: input.i18n.t("run.mcp.switch.hint"),
      category: input.i18n.t("run.group.mcp"),
      keybind: DEFAULT_KEYBINDS["tools:servers"],
      slash: "mcp",
      onSelect: () => input.dialog.open(() => <PreferencesDialog defaultTab="mcp" />),
    },
    {
      id: "agent:next",
      title: input.i18n.t("run.agent.next"),
      description: input.i18n.t("run.agent.next.hint"),
      category: input.i18n.t("run.group.agent"),
      keybind: DEFAULT_KEYBINDS["agent:next"],
      slash: "agent",
      onSelect: () => input.turnSetup.agent.move(1),
    },
    {
      id: "agent:prev",
      title: input.i18n.t("run.agent.prev"),
      description: input.i18n.t("run.agent.prev.hint"),
      category: input.i18n.t("run.group.agent"),
      keybind: DEFAULT_KEYBINDS["agent:prev"],
      onSelect: () => input.turnSetup.agent.move(-1),
    },
    {
      id: "model:next-variant",
      title: input.i18n.t("run.model.effort"),
      description: input.i18n.t("run.model.effort.hint"),
      category: input.i18n.t("run.group.model"),
      keybind: DEFAULT_KEYBINDS["model:next-variant"],
      onSelect: () => {
        input.turnSetup.model.variant.cycle()
      },
    },
  ])

  const sessionActionCommands = createMemo(() => [
    {
      id: "chat:rewind",
      title: input.i18n.t("run.chat.undo"),
      description: input.i18n.t("run.chat.undo.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "undo",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: async () => {
        const sessionId = input.params.id
        if (!sessionId) return
        if (input.status()?.status !== "idle") {
          await input.dirClient.client.cancelTurn({ sessionId }).catch(() => {})
        }
        const revert = input.info()?.rewind?.messageId
        const turns = input.userMessages()
        const message = (revert ? turnsBefore(turns, revert) : turns).at(-1)
        if (!message) return
        await input.dirClient.client.rewindSession({ sessionId, rewindRequest: { messageId: message.id } })
        const blocks = input.conversations.data.block[message.id]
        if (blocks) {
          const restored = draftFromMessageBlocks(blocks, { directory: input.dirClient.directory })
          input.composerDraft.set(restored)
        }
        input.setActiveMessage(turnsBefore(turns, message.id).at(-1))
      },
    },
    {
      id: "chat:replay",
      title: input.i18n.t("run.chat.redo"),
      description: input.i18n.t("run.chat.redo.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "redo",
      disabled: !input.params.id || !input.info()?.rewind?.messageId,
      onSelect: async () => {
        const sessionId = input.params.id
        if (!sessionId) return
        const rewoundTo = input.info()?.rewind?.messageId
        if (!rewoundTo) return
        const turns = input.userMessages()
        const nextMessage = turnAfter(turns, rewoundTo)
        if (!nextMessage) {
          await input.dirClient.client.undoRewind({ sessionId })
          input.composerDraft.reset()
          input.setActiveMessage(turns.at(-1))
          return
        }
        await input.dirClient.client.rewindSession({ sessionId, rewindRequest: { messageId: nextMessage.id } })
        input.setActiveMessage(turnsBefore(turns, nextMessage.id).at(-1))
      },
    },
    {
      id: "chat:condense",
      title: input.i18n.t("run.chat.compact"),
      description: input.i18n.t("run.chat.compact.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "compact",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: async () => {
        const sessionId = input.params.id
        if (!sessionId) return
        const model = input.turnSetup.model.current()
        if (!model) {
          showToast({
            title: input.i18n.t("compose.noModel.title"),
            description: input.i18n.t("compose.noModel.body"),
          })
          return
        }
        try {
          await input.dirClient.client.compactSession({
            "Idempotency-Key": idempotencyKey(),
            sessionId,
            compactSessionRequest: { modelId: model.id, providerId: model.provider.id },
          })
        } catch {
          showToast({
            tone: "error",
            title: input.i18n.t("run.chat.compact"),
            description: input.i18n.t("shared.state.requestFailed"),
          })
        }
      },
    },
    {
      id: "chat:branch",
      title: input.i18n.t("run.chat.branch"),
      description: input.i18n.t("run.chat.branch.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "fork",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: () => input.dialog.open(() => <BranchPickerDialog />),
    },
    {
      id: "chat:tasks",
      title: input.i18n.t("run.chat.subtasks"),
      description: input.i18n.t("run.chat.subtasks.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "tasks",
      disabled: !input.params.id,
      onSelect: () => input.dialog.open(() => <DialogTasks />),
    },
    {
      id: "chat:stop-agents",
      title: input.i18n.t("run.chat.stopAgents"),
      description: input.i18n.t("run.chat.stopAgents.hint"),
      category: input.i18n.t("run.group.chat"),
      slash: "kill",
      disabled: !input.params.id,
      onSelect: () => input.dialog.open(() => <DialogKillAgents />),
    },
  ])

  const shareCommands = createMemo(() => {
    if (!sessionExportsEnabled(input.conversations.data.config)) return []
    return [
      {
        id: "share:export",
        title: input.i18n.t("run.share.session"),
        description: input.i18n.t("run.share.session.hint"),
        category: input.i18n.t("run.group.chat"),
        slash: "share",
        disabled: !input.params.id,
        onSelect: () => {
          const sessionId = input.params.id
          if (!sessionId) return
          input.dialog.open(() => <DialogShareSession sessionId={sessionId} directory={input.dirClient.directory} />)
        },
      },
    ]
  })

  input.actionRegistry.register("session", () =>
    combineCommandSections([
      sessionCommands(),
      fileCommands(),
      viewCommands(),
      messageCommands(),
      agentCommands(),
      sessionActionCommands(),
      shareCommands(),
    ]),
  )
}
