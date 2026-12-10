import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { createMediaQuery } from "@solid-primitives/media"
import { useNavigate, useParams } from "@solidjs/router"
import type { PromptMessage } from "@ellmgate-ai/sdk"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useFileStore } from "@/context/files/file-store"
import { useConversations } from "@/context/conversation/conversation-store"
import { useWorkbench } from "@/context/workbench/workbench"
import { useActions } from "@/context/actions/actions"
import { useLocale } from "@/context/locale/locale"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useComposerDraft } from "@/context/composer/composer-draft"
import { useReviewNotes } from "@/context/review/review-notes"
import { ChatHeader, StartBackdrop, StartHero } from "@/components/chat-view"
import { transcriptFailure, type TranscriptFailure } from "@/pages/chat/transcript-failure"
import { TranscriptLoading, TranscriptUnavailable } from "@/pages/chat/transcript-state"
import { ViewerPane } from "@/components/chat-view/viewer-pane"
import { SessionStatusBar } from "@/components/session-status-bar"
import { noteNavMilestone } from "@/utils/nav-timing"
import { itemsMatch } from "@/utils/list-equality"
import { createTitleEditor } from "@/pages/chat/use-title-editor"
import { DialogDeleteSession } from "@/pages/chat/dialog-delete-session"
import { createTurnBackfill } from "@/pages/chat/use-turn-backfill"
import { createOlderHistory } from "@/pages/chat/older-history"
import { MessageTimeline } from "@/pages/chat/message-timeline"
import { SessionTitleBar } from "@/pages/chat/session-title-bar"
import { useSessionCommands } from "@/pages/chat/use-session-commands"
import { SessionPromptDock } from "@/pages/chat/session-prompt-dock"
import { useSessionHashScroll } from "@/pages/chat/use-session-hash-scroll"
import { createTimelineScroll } from "@/pages/chat/use-timeline-scroll"
import { createSessionRemoval } from "@/pages/chat/use-session-removal"
import { createSecondaryPanes } from "@/pages/chat/use-secondary-panes"
import { createPermissionReply } from "@/pages/chat/use-permission-reply"
import { useRoutedProviderNotice } from "@/pages/chat/use-provider-notice"
import { useNavMarks } from "@/pages/chat/use-nav-marks"
import { useTabHandoff } from "@/pages/chat/use-tab-handoff"
import { classifyPageKey } from "@/pages/chat/page-input"
import { openingTurnStart, stepTarget, turnsBeforeRevert, turnsFrom } from "@/pages/chat/turn-window"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import type { BackgroundProcess } from "@ellmgate-ai/sdk"
import { turnPolicyStop, type PolicyStop } from "@/context/policy/policy-outcome"
import { policySignals } from "@/context/policy/policy-signals"
import { locateById } from "@/context/workspace/store/sorted-slot"
import { createPolicyHold } from "@/pages/chat/policy/use-policy-hold"
import { createBackgroundProcesses } from "@/pages/chat/policy/use-background-processes"
import { BackgroundProcessList, StopProcessDialog } from "@/pages/chat/policy/background-processes"
import type { PolicyChoices } from "@/pages/chat/policy/policy-notices"
import { Composer } from "@/components/composer/composer"
import { useComposerFolder } from "@/components/composer/composer-folder"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

type Flags = Record<string, boolean>

const NO_TURNS: PromptMessage[] = []
const IDLE_STATUS = { status: "idle" as const }
const anchorFor = (id: string) => `message-${id}`

export default function SessionPage() {
  const params = useParams()
  const sessionId = () => params.id
  const chats = useConversations()
  const bench = useWorkbench()
  const sessionPath = (id: string) => `/${params.dir}/session/${id}`
  const turnSetup = useTurnSetup()
  const sessionKey = createMemo(() => (params.id ? `${params.dir}/${params.id}` : `${params.dir}`))
  const i18n = useLocale()
  const t = i18n.t as Translate
  const dialog = useModalStack()
  const workspaceScope = createMemo(() => params.dir ?? "")
  const navigate = useNavigate()
  const actions = useActions()
  const sessionTabs = createMemo(() => bench.tabs(sessionKey))
  const composerDraft = useComposerDraft()
  const notes = useReviewNotes()
  const wideLayout = createMediaQuery("(min-width: 768px)")
  const fileStore = useFileStore()
  const dirClient = useDirectoryClient()

  const pendingPermission = createMemo(() => (params.id ? chats.data.permission[params.id]?.[0] : undefined))
  const pendingQuestion = createMemo(() => (params.id ? chats.data.question[params.id]?.[0] : undefined))
  const blocked = createMemo(() => !!pendingPermission() || !!pendingQuestion())

  const sessionInfo = createMemo(() => (params.id ? chats.session.get(params.id) : undefined))
  const status = createMemo(() => chats.data.session_status[params.id ?? ""] ?? IDLE_STATUS)
  const sessionMessages = createMemo(() => (params.id ? (chats.data.message[params.id] ?? []) : []))
  const [syncFailure, setSyncFailure] = createSignal<TranscriptFailure | null>(null)
  const messagesReady = createMemo(() => !params.id || chats.data.message[params.id] !== undefined)

  const [view$, setView] = createStore({
    expanded: {} as Flags,
    userToggled: {} as Flags,
    focusedTurn: undefined as string | undefined,
    pendingTurn: undefined as string | undefined,
    turnStart: 0,
    worktreeChoice: "main",
  })

  const userTurns = createMemo(
    () => sessionMessages().filter((message): message is PromptMessage => message.role === "user"),
    NO_TURNS,
    { equals: itemsMatch },
  )
  const shownTurns = createMemo(() => turnsBeforeRevert(userTurns(), sessionInfo()?.rewind?.messageId), NO_TURNS, {
    equals: itemsMatch,
  })
  const renderedUserMessages = createMemo(() => turnsFrom(shownTurns(), view$.turnStart), NO_TURNS, {
    equals: itemsMatch,
  })
  const latestTurn = createMemo(() => shownTurns().at(-1))
  const emptyChat = createMemo(
    () => !params.id || (messagesReady() && shownTurns().length === 0 && status().status === "idle"),
  )
  const focusedMessage = createMemo(() => {
    const focused = view$.focusedTurn
    const match = focused ? shownTurns().find((message) => message.id === focused) : undefined
    return match ?? latestTurn()
  })
  const setActiveMessage = (message: PromptMessage | undefined) => setView("focusedTurn", message?.id)

  const folder = useComposerFolder()
  const worktreeTarget = createMemo(() => folder.worktreeFor(view$.worktreeChoice))

  const toggleSteps = (id: string, next: (open: boolean | undefined) => boolean) => {
    setView("userToggled", id, true)
    setView("expanded", id, next)
  }

  const panes = createSecondaryPanes({ primary: sessionId, show: (id) => navigate(sessionPath(id)) })
  const reply = createPermissionReply({
    dirClient,
    approvalId: () => pendingPermission()?.id,
    failureTitle: () => i18n.t("shared.state.requestFailed"),
    unknownErrorText: () => i18n.t("errors.unknown"),
  })
  const policyHold = createPolicyHold({
    sessionId,
    session: sessionInfo,
    client: () => dirClient.client,
    signals: policySignals,
    clearStoredHold: (id) => {
      const hit = locateById(chats.data.session, id)
      if (hit.found) chats.set("session", hit.index, "policyHold", undefined)
    },
    latestPrompt: () => latestTurn(),
    execution: () => chats.data.config?.execution,
    onFailed: () => showToast({ tone: "error", title: i18n.t("shared.state.requestFailed") }),
    onAcknowledgeFailed: () => showToast({ tone: "error", title: i18n.t("policy.hold.ackFailed") }),
  })
  const backgroundProcesses = createBackgroundProcesses({
    client: () => dirClient.client,
    sessionId,
    events: dirClient.event,
    onStopFailed: () => showToast({ tone: "error", title: i18n.t("background.stop.failed") }),
  })
  const policyStop = (turnId: string) =>
    turnPolicyStop({ turnId, messages: sessionMessages(), blocksOf: (id) => chats.data.block[id] })
  const policyChoices = (turnId: string, stop: PolicyStop): PolicyChoices | undefined => {
    if (turnId !== latestTurn()?.id || status().status !== "idle" || policyHold.hold()) return undefined
    return {
      busy: policyHold.busy(),
      retryOffered: policyHold.retryOffered(stop.action),
      onChoose: (choice) => void policyHold.choose(choice),
    }
  }
  const removal = createSessionRemoval({
    dirClient,
    conversations: chats,
    i18n,
    navigate,
    directory: () => params.dir,
    currentID: sessionId,
  })
  const titleEditor = createTitleEditor({
    sessionId,
    sessionKey,
    currentTitle: () => sessionInfo()?.title,
    dirClient,
    conversations: chats,
    i18n,
  })

  const scroll = createTimelineScroll({
    onTurnInView: (id) => {
      if (id !== view$.focusedTurn) setView("focusedTurn", id)
    },
  })
  const backfill = createTurnBackfill({
    turnStart: () => view$.turnStart,
    setTurnStart: (next) => setView("turnStart", next),
    scroller: scroll.viewport,
  })
  const olderHistory = createOlderHistory({
    sessionId: () => params.id,
    turnStart: () => view$.turnStart,
    hasOlder: (id) => chats.session.history.hasOlder(id),
    loading: (id) => chats.session.history.loadingOlder(id),
    load: (id, onPrepend) => chats.session.history.loadOlder(id, onPrepend),
    shiftTurnStart: (by) => setView("turnStart", (start) => start + by),
    scheduleBackfill: backfill.schedule,
  })
  const fetchOlderHistory = (pending: Promise<void>) => void pending.catch(() => undefined)
  const hashScroll = useSessionHashScroll({
    sessionKey,
    sessionId,
    messagesReady,
    visibleUserMessages: shownTurns,
    turnStart: () => view$.turnStart,
    currentMessageId: () => view$.focusedTurn,
    pendingMessage: () => view$.pendingTurn,
    setPendingMessage: (value) => setView("pendingTurn", value),
    setActiveMessage,
    setTurnStart: (value) => setView("turnStart", value),
    scheduleTurnBackfill: backfill.schedule,
    follow: scroll.follow,
    scroller: scroll.viewport,
    anchor: anchorFor,
    scheduleScrollState: scroll.queueFlags,
    consumePendingMessage: bench.pendingMessage.consume,
  })

  const jumpToLatest = () => {
    setView("focusedTurn", undefined)
    scroll.follow.snapToEnd()
    hashScroll.clearMessageHash()
    scroll.queueViewportFlags()
  }

  const navigateMessageByOffset = (offset: number) => {
    const turns = shownTurns()
    const focused = focusedMessage()
    const target = stepTarget({
      count: turns.length,
      currentIndex: focused ? turns.findIndex((turn) => turn.id === focused.id) : -1,
      offset,
    })
    if (target.kind === "latest") return jumpToLatest()
    if (target.kind !== "index") return
    scroll.follow.detach()
    hashScroll.scrollToMessage(turns[target.index], "auto")
  }

  let promptField: HTMLDivElement | undefined
  const onPageKey = (event: KeyboardEvent) => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const intent = classifyPageKey({
      key: event.key,
      modifier: event.ctrlKey || event.metaKey,
      focus: focused && {
        tagName: focused.tagName,
        editable: focused.isContentEditable,
        guarded: !!focused.closest("[data-prevent-autofocus]"),
      },
      focusIsPrompt: !!focused && focused === promptField,
      dialogOpen: !!dialog.current,
      blocked: blocked(),
    })
    if (intent === "blur-prompt") promptField?.blur()
    if (intent === "scroll-gesture") scroll.markGesture()
    if (intent === "focus-prompt") promptField?.focus()
  }

  useRoutedProviderNotice(() => turnSetup.model.current()?.provider.id)
  useTabHandoff({
    layout: bench,
    sessionId,
    directory: workspaceScope,
    workspaceTabs: () => bench.tabs(workspaceScope),
    sessionTabs,
  })
  useNavMarks({
    directory: () => params.dir,
    sessionId,
    milestones: [
      { name: "storage:file-view-ready", reached: () => fileStore.ready() },
      { name: "session:data-ready", reached: () => !!params.id && chats.data.message[params.id] !== undefined },
    ],
  })
  useSessionCommands({
    actionRegistry: actions,
    dialog,
    i18n,
    turnSetup,
    composerDraft,
    dirClient,
    conversations: chats,
    params,
    navigate,
    info: sessionInfo,
    status,
    userMessages: userTurns,
    visibleUserMessages: shownTurns,
    activeMessage: focusedMessage,
    navigateMessageByOffset,
    setExpanded: toggleSteps,
    setActiveMessage,
  })

  function syncTranscript(id: string) {
    setSyncFailure(null)
    chats.session.sync(id).catch((error: unknown) => {
      if (params.id === id) setSyncFailure(transcriptFailure(id, error, i18n.t("errors.unknown")))
    })
  }

  createEffect(() => {
    void dirClient.directory
    if (params.id) syncTranscript(params.id)
  })

  createEffect(
    on(
      () => latestTurn()?.id,
      () => {
        const latest = latestTurn()
        if (latest?.agent) turnSetup.agent.set(latest.agent)
        if (latest?.model) turnSetup.model.set(latest.model)
      },
    ),
  )

  createEffect(
    on(
      () => latestTurn()?.id,
      (latest, before) => {
        if (latest && before && latest > before) setView("focusedTurn", undefined)
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      sessionKey,
      () => {
        setView("focusedTurn", undefined)
        setView("expanded", reconcile({}))
        setView("userToggled", reconcile({}))
        scroll.spy.clear()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => params.dir,
      (dir) => {
        if (dir) setView("worktreeChoice", "main")
      },
      { defer: true },
    ),
  )

  createEffect(() => {
    const latest = latestTurn()?.id
    if (!latest) return
    const working = status().status !== "idle"
    if (!untrack(() => view$.userToggled[latest])) setView("expanded", latest, working)
  })

  createEffect(
    on(
      scroll.follow.detached,
      (scrolled) => {
        if (scrolled) return
        setView("focusedTurn", undefined)
        hashScroll.clearMessageHash()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [sessionId(), messagesReady()] as const,
      ([id, ready]) => {
        backfill.cancel()
        setView("turnStart", 0)
        if (!(id && ready)) return
        setView("turnStart", openingTurnStart(shownTurns().length))
        backfill.schedule()
      },
      { defer: true },
    ),
  )

  onMount(() => document.addEventListener("keydown", onPageKey))
  onCleanup(() => {
    backfill.cancel()
    document.removeEventListener("keydown", onPageKey)
  })

  const confirmDelete = (id: string) =>
    dialog.open(() => (
      <DialogDeleteSession
        name={chats.session.get(id)?.title || i18n.t("chats.untitled")}
        i18n={i18n}
        dialog={dialog}
        onConfirm={() => removal.remove(id)}
      />
    ))

  const confirmStopProcess = (process: BackgroundProcess) =>
    dialog.open(() => (
      <StopProcessDialog
        process={process}
        t={t}
        onCancel={() => dialog.dismiss()}
        onConfirm={() => {
          dialog.dismiss()
          void backgroundProcesses.stop(process.id)
        }}
      />
    ))

  const titleBar = (id: string) => (
    <SessionTitleBar
      sessionId={id}
      title={sessionInfo()?.title}
      parentId={sessionInfo()?.parentId}
      centered={wideLayout()}
      editor={titleEditor.state}
      t={t}
      fieldRef={titleEditor.setFieldRef}
      onBeginEdit={titleEditor.begin}
      onCancelEdit={titleEditor.cancel}
      onCommitEdit={titleEditor.commit}
      onDraft={(value) => titleEditor.update("draft", value)}
      onMenuChange={(open) => titleEditor.update("menuOpen", open)}
      onRenameQueued={(queued) => titleEditor.update("pendingRename", queued)}
      onBack={() => navigate(sessionPath(sessionInfo()?.parentId ?? ""))}
      onArchive={(target) => void removal.archive(target)}
      onDelete={confirmDelete}
    />
  )

  const timeline = (id: string) => (
    <MessageTimeline
      sessionId={id}
      showHeader={!!(sessionInfo()?.title || sessionInfo()?.parentId)}
      header={titleBar(id)}
      centered={wideLayout()}
      isDesktop={wideLayout()}
      scroll={scroll.flags()}
      t={t}
      turnStart={view$.turnStart}
      renderedUserMessages={renderedUserMessages()}
      lastUserMessageID={latestTurn()?.id}
      expanded={view$.expanded}
      anchor={anchorFor}
      setScrollRef={scroll.attachViewport}
      setContentRef={scroll.attachContent}
      hasScrollGesture={scroll.gestureActive}
      onMarkScrollGesture={scroll.markGesture}
      onScheduleScrollState={scroll.queueFlags}
      onTimelineScroll={scroll.follow.onScroll}
      onTimelineInteract={scroll.follow.onInteract}
      onScrollSpyScroll={scroll.spy.onScroll}
      onResumeScroll={jumpToLatest}
      onRenderEarlier={() => setView("turnStart", 0)}
      hasOlderHistory={chats.session.history.hasOlder(id)}
      loadingOlderHistory={chats.session.history.loadingOlder(id)}
      historyCapped={chats.session.history.capped(id)}
      onLoadOlderHistory={() => fetchOlderHistory(olderHistory.request())}
      onNearTop={(scrollTop) => fetchOlderHistory(olderHistory.onScroll(scrollTop))}
      onRegisterMessage={scroll.spy.register}
      onUnregisterMessage={scroll.spy.unregister}
      onFirstTurnMount={() => noteNavMilestone({ dir: params.dir, to: id, name: "session:first-turn-mounted" })}
      onToggleExpanded={(turn) => toggleSteps(turn, (open) => !open)}
      policyStop={policyStop}
      policyChoices={policyChoices}
    />
  )

  return (
    <div class="relative size-full flex flex-col overflow-hidden bg-background">
      <ChatHeader />
      <div class="flex flex-1 min-h-0 flex-col md:flex-row">
        <div
          class="@container relative flex flex-1 flex-col h-full min-h-0 pt-2 md:pt-3 bg-background"
          style={{ "--prompt-height": scroll.dockHeight() ? `${scroll.dockHeight()}px` : undefined }}
        >
          <div class="min-h-0 flex-1 overflow-hidden">
            <Switch>
              <Match when={emptyChat()}>
                <StartBackdrop />
              </Match>
              <Match when={syncFailure()?.id === params.id && syncFailure()}>
                {(failure) => (
                  <TranscriptUnavailable
                    reason={failure().reason}
                    permanent={failure().permanent}
                    onRetry={() => syncTranscript(failure().id)}
                    onNewChat={() => navigate(`/${params.dir}/session`)}
                  />
                )}
              </Match>
              <Match when={params.id && !messagesReady()}>
                <TranscriptLoading />
              </Match>
              <Match when={params.id}>{(id) => <Show when={focusedMessage()}>{timeline(id())}</Show>}</Match>
            </Switch>
          </div>
          <SessionPromptDock
            centered={wideLayout()}
            empty={emptyChat()}
            lead={<StartHero />}
            questionRequest={pendingQuestion}
            permissionRequest={pendingPermission}
            blocked={blocked()}
            t={t}
            responding={reply.busy()}
            sessionOfferWithdrawn={reply.sessionOfferWithdrawn}
            updateRequired={policySignals.updateRequired()}
            execution={chats.data.config?.execution}
            policyHold={
              policyHold.hold()
                ? {
                    hold: policyHold.hold() ?? { action: undefined },
                    busy: policyHold.busy(),
                    retryOffered: policyHold.retryOffered(policyHold.hold()?.action),
                    onChoose: (choice) => void policyHold.choose(choice),
                  }
                : undefined
            }
            backgroundProcesses={
              <BackgroundProcessList
                processes={backgroundProcesses.processes()}
                t={t}
                locale={i18n.locale()}
                stopping={backgroundProcesses.stopping}
                onStop={confirmStopProcess}
              />
            }
            onDecide={(verdict, message) => void reply.answer(verdict, message)}
            composer={
              <Composer
                ref={(el) => {
                  promptField = el
                }}
                startInWorktree={worktreeTarget()}
                onWorktreeChoiceCleared={() => setView("worktreeChoice", "main")}
                onSubmit={() => {
                  notes.clear()
                  jumpToLatest()
                }}
              />
            }
            setPromptDockRef={scroll.attachDock}
          />
          <SessionStatusBar />
        </div>
        <Show when={wideLayout() && panes.panes().length > 0}>
          <For each={panes.panes()}>
            {(paneID) => (
              <ViewerPane
                sessionId={paneID}
                onClose={() => panes.close(paneID)}
                onPromote={() => panes.promote(paneID)}
              />
            )}
          </For>
        </Show>
      </div>
    </div>
  )
}
