import { Show, createEffect, createMemo, createSignal, onCleanup, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { createFocusSignal } from "@solid-primitives/active-element"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { Lightbox } from "@ellmgate-ai/ui/overlays/lightbox"
import { ProviderSetupDialog } from "@/components/provider-connect/provider-setup"
import { LiveVoiceOverlay } from "@/components/live-voice-overlay"
import { VoiceNoteDialog } from "@/components/voice-note-dialog"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { useComposerDraft, type ContentPart, type DraftParts } from "@/context/composer/composer-draft"
import { blankDraft, promptText } from "@/context/composer/draft-model"
import { useVoiceOptional } from "@/context/voice"
import { acceptsModelFile } from "@ellmgate-ai/sdk/model-file-input"
import { createPromptAttachments, ACCEPTED_FILE_TYPES } from "./attachments"
import { revealCaret } from "./caret-scroll"
import { createCommentNavigation } from "./comment-navigation"
import { ComposerActions } from "./composer-actions"
import { createComposerEditor } from "./composer-editor"
import { createComposerKeydown } from "./composer-keys"
import { applyVoiceNote, detectPopoverTrigger, textOnlyPrompt } from "./composer-rules"
import { useComposerState } from "./composer-state"
import { ComposerSurface } from "./composer-surface"
import { ComposerToolbar } from "./composer-toolbar"
import { PromptContextItems } from "./context-items"
import { PromptDragOverlay } from "./drag-overlay"
import { setCursorPosition } from "./editor-dom"
import { promptLength } from "./history"
import { createHistoryStore } from "./history-store"
import { PromptImageAttachments } from "./image-attachments"
import { createLiveVoiceSpeaker } from "./live-voice-speaker"
import { PromptMediaAttachments } from "./media-attachments"
import { createMentionLists, mentionKey } from "./mention-lists"
import { PLACEHOLDER_ROTATE_MS, PROMPT_EXAMPLE_COUNT, promptExampleKey, promptPlaceholder } from "./placeholder"
import { SendBlockedStatus, sendBlockedText } from "./send-blocked-status"
import { PromptPopover, type AtOption, type SlashCommand } from "./slash-popover"
import { SuggestionChips } from "./smart-suggestions"
import { createPromptSubmit, type SubmitOptions } from "./submit"
import { createVoiceBridge } from "./voice-bridge"
import { appendTextToPrompt } from "./voice-transcript"

type ComposerProps = {
  startInWorktree?: string
  class?: string
  onSubmit?: () => void
  ref?: (el: HTMLDivElement) => void
  onWorktreeChoiceCleared?: () => void
  improvementRunning?: boolean
}

type ComposerMode = "normal" | "shell"
type OpenPopover = "at" | "slash" | null

const FORM_CLASS =
  "group/composer relative overflow-clip rounded-[1.75rem] bg-card shadow-input transition-shadow duration-150 focus-within:shadow-input-focus"

const nextFrame = (work: () => void) => requestAnimationFrame(work)

const mentionPart = (option: AtOption): ContentPart =>
  option.type === "agent"
    ? { type: "agent", name: option.name, content: `@${option.name}`, start: 0, end: 0 }
    : { type: "file", path: option.path, content: `@${option.path}`, start: 0, end: 0 }

function useRotatingExample(active: () => boolean) {
  const [slot, setSlot] = createSignal(Math.floor(Math.random() * PROMPT_EXAMPLE_COUNT))
  createEffect(() => {
    if (!active()) return
    const rotate = () => setSlot((index) => (index + 1) % PROMPT_EXAMPLE_COUNT)
    const handle = setInterval(rotate, PLACEHOLDER_ROTATE_MS)
    onCleanup(() => clearInterval(handle))
  })
  return slot
}

export const Composer: Component<ComposerProps> = (props) => {
  const draft = useComposerDraft()
  const dialogs = useModalStack()
  const commands = useActions()
  const { t } = useLocale()
  const voice = useVoiceOptional()
  const state = useComposerState()

  let editorNode: HTMLDivElement | undefined
  let scrollerNode: HTMLDivElement | undefined
  let commandListNode: HTMLDivElement | undefined
  const editor = () => editorNode
  const requireEditor = () => editorNode as HTMLDivElement
  const queueScroll = () => nextFrame(() => revealCaret(scrollerNode, editorNode))

  const [view, setView] = createStore({ popover: null as OpenPopover, mode: "normal" as ComposerMode, dragging: false })
  const setPopover = (popover: OpenPopover) => setView("popover", popover)
  const setMode = (mode: ComposerMode) => setView("mode", mode)
  const closePopover = () => setPopover(null)

  const [composing, setComposing] = createSignal(false)
  const focused = createFocusSignal(() => requireEditor())
  const exampleSlot = useRotatingExample(() => !state.sessionId())

  const history = createHistoryStore()
  const comments = createCommentNavigation()
  const voiceBridge = createVoiceBridge((text) => draft.set(appendTextToPrompt(draft.current(), text)))
  const speak = createLiveVoiceSpeaker()

  const translate = (key: string, values?: Record<string, string>) =>
    t(key as Parameters<typeof t>[0], values as Parameters<typeof t>[1])

  const placeholder = createMemo(() =>
    promptPlaceholder({
      mode: view.mode,
      commentCount: state.commentCount(),
      example: translate(promptExampleKey(exampleSlot())),
      t: translate,
    }),
  )

  createEffect(() => {
    if (focused()) return
    closePopover()
    setComposing(false)
  })

  const composer = createComposerEditor({
    editor,
    interim: voiceBridge.interim,
    onCleared: () => {
      closePopover()
      history.leaveIfTyping()
    },
    onEdited: (parts, caret) => {
      const trigger = view.mode === "shell" ? undefined : detectPopoverTrigger(promptText(parts), caret)
      if (trigger) lists[trigger.kind === "at" ? "mentions" : "commands"].setQuery(trigger.query)
      setPopover(trigger?.kind ?? null)
      history.leaveIfTyping()
    },
    afterEdit: queueScroll,
  })

  const insert = (part: ContentPart) => {
    if (composer.insertPart(part)) closePopover()
  }

  const pickMention = (option: AtOption | undefined) => {
    if (option) insert(mentionPart(option))
  }

  const runBuiltinCommand = (target: HTMLDivElement, id: string) => {
    target.replaceChildren()
    draft.set(blankDraft(), 0)
    commands.trigger(id, "slash")
  }

  const stageCustomCommand = (target: HTMLDivElement, trigger: string) => {
    const typed = `/${trigger} `
    target.textContent = typed
    draft.set(textOnlyPrompt(typed), typed.length)
    nextFrame(() => {
      target.focus()
      setCursorPosition(target, typed.length)
    })
  }

  const pickCommand = (entry: SlashCommand | undefined) => {
    if (!entry) return
    closePopover()
    if (entry.type === "custom") stageCustomCommand(requireEditor(), entry.trigger)
    else runBuiltinCommand(requireEditor(), entry.id)
  }

  const lists = createMentionLists({
    recentPaths: comments.recentPaths,
    onMention: pickMention,
    onCommand: pickCommand,
  })

  createEffect(() => {
    const highlighted = lists.commands.highlighted()
    const container = commandListNode
    if (!highlighted || !container) return
    nextFrame(() =>
      container
        .querySelector(`[data-slash-id="${highlighted}"]`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
    )
  })

  const acceptPopover = () => {
    if (view.popover === "at") pickMention(lists.activeMention())
    else if (view.popover === "slash") pickCommand(lists.activeCommand())
  }

  const recall = (entry: DraftParts, edge: "start" | "end") => {
    const offset = edge === "start" ? 0 : promptLength(entry)
    history.setApplying(true)
    draft.set(entry, offset)
    nextFrame(() => {
      const target = requireEditor()
      target.focus()
      setCursorPosition(target, offset)
      history.setApplying(false)
      queueScroll()
    })
  }

  const stepHistory = (direction: "up" | "down") => {
    const found = history.step(direction, view.mode, draft.current())
    if (found) recall(found.prompt, found.cursor)
    return Boolean(found)
  }

  const acceptedFiles = createMemo(() =>
    view.mode === "normal" ? ACCEPTED_FILE_TYPES.filter((mime) => acceptsModelFile(mime, state.fileInput())) : [],
  )
  const attachmentBlocked = createMemo(() =>
    view.mode === "normal" && state.images().some(({ mime }) => !acceptsModelFile(mime, state.fileInput())),
  )

  const attachments = createPromptAttachments({
    acceptedFiles,
    editor,
    isFocused: focused,
    isDialogActive: () => Boolean(dialogs.current),
    setDragging: (dragging) => setView("dragging", dragging),
    addPart: insert,
  })

  const submission = createPromptSubmit({
    info: state.info,
    imageAttachments: state.images,
    mediaAttachments: state.media,
    commentCount: state.commentCount,
    mode: () => view.mode,
    working: state.working,
    sendBlock: state.sendBlock,
    editor,
    queueScroll,
    promptLength,
    addToHistory: history.record,
    resetHistoryNavigation: history.reset,
    setMode,
    setPopover,
    startInWorktree: () => props.startInWorktree,
    onWorktreeChoiceCleared: props.onWorktreeChoiceCleared,
    onSubmit: props.onSubmit,
    onNeedsAuth: (providerId) => dialogs.open(() => <ProviderSetupDialog provider={providerId} />),
  })

  const submit = (event: Event, options: SubmitOptions = {}) => {
    if (attachmentBlocked() && !state.working()) {
      event.preventDefault()
      return
    }
    void submission.handleSubmit(event, options)
  }

  const onKeyDown = createComposerKeydown({
    editor: requireEditor,
    mode: () => view.mode,
    setMode,
    popover: () => view.popover,
    popoverHasChoice: () =>
      view.popover === "at" ? lists.activeMention() !== undefined : lists.activeCommand() !== undefined,
    setPopover,
    composing,
    working: state.working,
    current: draft.current,
    browsingHistory: history.browsing,
    toggleDictation: () => voice?.stt.toggle(),
    insertNewline: () => insert({ type: "text", content: "\n", start: 0, end: 0 }),
    acceptPopover,
    popoverKey: (event) => {
      if (view.popover === "at") lists.mentions.handleKey(event)
      else if (view.popover === "slash") lists.commands.handleKey(event)
    },
    stepHistory,
    abort: () => void submission.abort(),
    submit,
  })

  const dropMedia = (id: string) => draft.set(draft.current().filter((part) => part.type !== "media" || part.id !== id))

  const fillSuggestion = (text: string) => {
    if (!editorNode) return
    editorNode.textContent = text
    editorNode.dispatchEvent(new Event("input", { bubbles: true }))
    editorNode.focus()
  }

  const addVoiceNote = (note: Parameters<typeof applyVoiceNote>[1]) => {
    voiceBridge.closeNote()
    const updated = applyVoiceNote(draft.current(), note, () => crypto.randomUUID())
    if (updated) draft.set(updated)
  }

  const removeLabel = () => t("compose.attachment.drop")

  return (
    <div class="relative flex size-full flex-col gap-3">
      <PromptPopover
        popover={view.popover}
        setSlashPopoverRef={(el) => (commandListNode = el)}
        atFlat={lists.mentions.entries()}
        atActive={lists.mentions.highlighted() ?? undefined}
        atKey={mentionKey}
        setAtActive={lists.mentions.highlight}
        onAtSelect={pickMention}
        slashFlat={lists.commands.entries()}
        slashActive={lists.commands.highlighted() ?? undefined}
        setSlashActive={lists.commands.highlight}
        onSlashSelect={pickCommand}
        commandKeybind={commands.keybind}
        t={translate}
      />
      <Show when={voice && voiceBridge.liveOpen()}>
        <LiveVoiceOverlay
          open={voiceBridge.liveOpen}
          onClose={voiceBridge.closeLive}
          onSpeakPrompt={speak}
          externalStatus={() => (state.working() ? "thinking" : "idle")}
        />
      </Show>

      <form
        onSubmit={submit}
        class={props.class ? `${FORM_CLASS} ${props.class}` : FORM_CLASS}
        classList={{ "border-dashed border-info": view.dragging && acceptedFiles().length > 0, hidden: voiceBridge.liveOpen() }}
      >
        <PromptDragOverlay dragging={view.dragging && acceptedFiles().length > 0} label={t("compose.drop")} />
        <PromptContextItems
          items={draft.context.items()}
          active={comments.isActive}
          openComment={comments.openComment}
          remove={(item) => {
            comments.discard(item)
            draft.context.remove(item.key)
          }}
          t={translate}
        />
        <PromptImageAttachments
          attachments={state.images()}
          onOpen={(image) => dialogs.open(() => <Lightbox src={image.dataUrl} alt={image.filename} />)}
          onRemove={attachments.removeImageAttachment}
          removeLabel={removeLabel()}
        />
        <PromptMediaAttachments attachments={state.media()} onRemove={dropMedia} removeLabel={removeLabel()} />
        <SuggestionChips
          visible={!draft.dirty()}
          suggestions={state.suggestions()}
          onPick={(suggestion) => fillSuggestion(suggestion.command)}
        />
        <ComposerSurface
          label={placeholder()}
          shell={view.mode === "shell"}
          empty={!draft.dirty()}
          bindScroller={(el) => (scrollerNode = el)}
          bindEditor={(el) => {
            editorNode = el
            props.ref?.(el)
          }}
          onInput={composer.syncFromEditor}
          onPaste={attachments.handlePaste}
          onKeyDown={onKeyDown}
          onComposing={setComposing}
        />
        <SendBlockedStatus message={state.working() ? undefined : attachmentBlocked()
          ? t("compose.attachment.modelUnsupported")
          : sendBlockedText(state.sendBlocked(), t)} />
        <div class="relative flex items-center justify-between gap-2 p-3">
          <ComposerToolbar mode={view.mode} />
          <ComposerActions
            mode={view.mode}
            working={state.working()}
            improveAgent={state.agent()}
            topLevel={state.topLevel()}
            loopRunning={props.improvementRunning ?? false}
            dirty={draft.dirty()}
            commentCount={state.commentCount()}
            sendBlocked={Boolean(state.sendBlocked()) || (!state.working() && attachmentBlocked())}
            acceptedFiles={acceptedFiles()}
            voiceAvailable={Boolean(voice)}
            onAttach={(file) => void attachments.addImageAttachment(file)}
            onOpenVoiceNote={voiceBridge.openNote}
            onOpenLiveVoice={voiceBridge.openLive}
            onStop={() => void submission.abort()}
            onImprove={(event) => submit(event, { improve: true })}
          />
        </div>
      </form>

      <Show when={voice}>
        <VoiceNoteDialog open={voiceBridge.noteOpen} onClose={voiceBridge.closeNote} onSubmit={addVoiceNote} />
      </Show>
    </div>
  )
}
