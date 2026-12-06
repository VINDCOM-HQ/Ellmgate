import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, type Accessor } from "solid-js"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"
import { useWebuiTheme } from "@/context/webui-theme"
import { useEnterpriseConfig } from "@/context/enterprise-config"
import { ComposerAddMenu } from "@/components/composer-add-menu"
import { ComposerStagedAttachment } from "@/components/composer-staged-attachment"
import { ComposerVoiceControls } from "@/components/composer-voice-controls"
import { VoiceNoteDialog, type VoiceNoteSubmitPayload } from "@/components/voice-note-dialog"
import { LiveVoiceOverlay } from "@/components/live-voice-overlay"
import { ModelPicker } from "@/components/model-picker"
import { ComposerToolsMenu } from "@/components/composer-tools-menu"
import { AgentPicker } from "@/components/agent-picker"
import { ChatComposerContextIndicators } from "@/components/chat-composer-context-indicators"
import { ComposerContextUsage } from "@/components/composer-context-usage"
import { useAdminChatModels } from "@/hooks/use-admin-chat-models"
import { useChatAgents } from "@/hooks/use-chat-agents"
import { Dynamic } from "solid-js/web"
import type { ChatAgentOption } from "@/types/agent-persona"
import { useGatewayChat } from "@/hooks/use-gateway-chat"
import { getGatewayUrl } from "@/config/gateway-url"
import { ThinkingIndicator } from "@/components/thinking-indicator"
import { ToolApprovalPrompts } from "@/components/tool-approval-prompt"
import { composerPlaceholderForChat } from "@/utils/composer-placeholder"
import { readChatThreadTopInsetPx } from "@/utils/chat-thread-layout"
import { firstNameFromEnterpriseUser, heroHeadlineForChat } from "@/utils/hero-headline"
import { personaProjectSectionForAgent } from "@/utils/persona-project-section"
import { validateStagedFiles } from "@/utils/prompt-attachments"
import { usePersonaProjects } from "@/hooks/use-persona-projects"
import { HeroBackdrop } from "@/components/hero-backdrop"
import { WEBUI_CHAT_MESSAGES_ID, messagesScrollSig, type WebuiHealth } from "@/app-helpers"
import { SidebarLogoMark } from "@/components/sidebar-logo-mark"
import { sidebarBrandSource } from "@/components/sidebar-brand-source"
import { ChatComposer } from "@/components/chat-composer"
import { ShortcutsHelpDialog } from "@/components/shortcuts-help-dialog"
import { ChatMessageRow } from "@/components/chat-message-row"
import { useComposerCatalogue } from "@/hooks/use-composer-catalogue"
import { useSessionList } from "@/hooks/use-session-list"
import { useSidebarLayout } from "@/hooks/use-sidebar-layout"
import { usePromptSend } from "@/hooks/use-prompt-send"
import { AppSidebar } from "@/components/app-sidebar"

export function App(props: { extension: Accessor<WebuiEnterpriseExtension | null> }) {
  const { theme } = useWebuiTheme()
  const enterprise = useEnterpriseConfig()
  const serverUrl = () => getGatewayUrl()

  const sidebarBrand = createMemo(() =>
    sidebarBrandSource(enterprise?.state.branding?.logoDark, theme() === "light" ? "light" : "dark"),
  )

  const sidebarLogoCollapsedSrc = createMemo(() => "/assets/branding/logo-mark-collapsed.svg")

  const gatewayUrl = getGatewayUrl()
  if (!enterprise) {
    throw new Error("WebUI authentication context missing — the auth gate did not initialise")
  }
  const enterpriseRequired = enterprise

  const models = useAdminChatModels(gatewayUrl, enterpriseRequired)
  const chatAgents = useChatAgents(gatewayUrl, enterpriseRequired)
  const chat = useGatewayChat({ baseUrl: gatewayUrl, enterprise: enterpriseRequired })
  const catalogue = useComposerCatalogue({
    gatewayUrl,
    enterprise: enterpriseRequired,
    extension: props.extension,
    models,
    chatAgents,
    chat,
  })
  const {
    composerStyle,
    composerWebSearchEnabled,
    persistComposerWebSearch,
    persistComposerStyle,
    webSearchPolicyView,
    composerContextModelLabel,
    composerContextModelTitle,
    composerContextModelProviderId,
    composerEffectiveModel,
    composerContextLimit,
    composerPromptTokens,
    mcpComposerHint,
    slashMenuItems,
    enterpriseHost,
    extensionToolsSection,
    extensionIndicator,
    composerPrefsScope,
    extensionSidebarLinks,
    navigateToRoute,
  } = catalogue

  const health = (): WebuiHealth => ({ state: "ok", version: "gateway" })
  const retryHealth = async (): Promise<void> => {}

  const personaProjects = usePersonaProjects(
    () => enterpriseRequired.state.user.email,
    () => chatAgents.selection(),
  )

  const healthOfflineDetail = createMemo(() => {
    const h = health()
    return h.state === "offline" ? h.detail : undefined
  })

  const [draft, setDraft] = createSignal("")
  const [pendingAttachments, setPendingAttachments] = createSignal<File[]>([])
  const [assistantFeedback, setAssistantFeedback] = createSignal<Record<string, "up" | "down">>({})
  const layout = useSidebarLayout({ chat, health })
  const {
    detailsPopoverOpen,
    setDetailsPopoverOpen,
    userProfileOpen,
    setUserProfileOpen,
    collapsedProjectsOpen,
    setCollapsedProjectsOpen,
    toggleSidebarCollapsed,
  } = layout

  let attachmentFileInputEl: HTMLInputElement | undefined

  function addComposerAttachments(list: FileList | File[] | null) {
    if (!list?.length) return
    const incoming = Array.from(list)
    const merged = [...pendingAttachments(), ...incoming]
    const v = validateStagedFiles(merged)
    if (!v.ok) {
      chat.setFlowError(v.error)
      return
    }
    const notice = attachmentNoticeFor(incoming)
    if (notice) {
      chat.setFlowError(notice)
      return
    }
    chat.setFlowError(null)
    setPendingAttachments(merged)
  }

  function removeComposerAttachment(index: number) {
    setPendingAttachments((files) => files.filter((_, i) => i !== index))
  }

  const [shortcutsHelpOpen, setShortcutsHelpOpen] = createSignal(false)
  onMount(() => {
    const isTyping = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)
    }
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.shiftKey && (e.key === "o" || e.key === "O")) {
        e.preventDefault()
        if (health().state === "ok") void chat.createSession()
      } else if (mod && !e.shiftKey && (e.key === "b" || e.key === "B")) {
        e.preventDefault()
        toggleSidebarCollapsed()
      } else if (e.key === "Escape") {
        if (shortcutsHelpOpen()) setShortcutsHelpOpen(false)
        else setOpenRowMenuId(null)
      } else if (e.key === "?" && !isTyping(e.target)) {
        e.preventDefault()
        setShortcutsHelpOpen((v) => !v)
      }
    }
    document.addEventListener("keydown", onKey)
    onCleanup(() => document.removeEventListener("keydown", onKey))
  })

  const sessionList = useSessionList({ chat, models, composerPrefsScope })
  const {
    sessionListSafe,
    setOpenRowMenuId,
    editingMessageId,
    editDraft,
    setEditDraft,
    beginEdit,
    cancelEdit,
    commitEdit,
  } = sessionList

  const agentListSafe = createMemo((): ChatAgentOption[] | undefined => {
    const r = chatAgents.resource
    if (r.state === "errored") return undefined
    return (r.latest ?? r()) as ChatAgentOption[] | undefined
  })

  const personaProjectLabels = createMemo(() => personaProjectSectionForAgent(chatAgents.selection(), agentListSafe()))

  const [heroLineVarietySalt, setHeroLineVarietySalt] = createSignal(0)
  let lastHeroAgentKey = "__init__"
  createEffect(() => {
    const sel = chatAgents.selection()
    const key = sel ?? "__null__"
    if (key !== lastHeroAgentKey) {
      lastHeroAgentKey = key
      setHeroLineVarietySalt(Math.floor(Math.random() * 0x7fff_ffff))
    }
  })

  const heroHeadline = createMemo(() =>
    heroHeadlineForChat({
      firstName: enterprise ? firstNameFromEnterpriseUser(enterprise.state.user) : undefined,
      agentName: chatAgents.selection(),
      agents: agentListSafe(),
      varietySalt: heroLineVarietySalt(),
    }),
  )

  const messageListSafe = chat.messagesForDisplay

  const messagesInitialLoad = createMemo(() => {
    if (chat.messages.state === "unresolved") return true
    if (chat.messages.state === "errored") return false
    return chat.messages.loading && (messageListSafe()?.length ?? 0) === 0
  })

  const [chatScrollRootEl, setChatScrollRootEl] = createSignal<HTMLDivElement | undefined>(undefined)

  function chatScrollRoot(): HTMLElement | null {
    return chatScrollRootEl() ?? document.getElementById(WEBUI_CHAT_MESSAGES_ID)
  }

  function scrollLastMessageToTop() {
    requestAnimationFrame(() => {
      const el = chatScrollRoot()
      if (!el) return
      const articles = el.querySelectorAll<HTMLElement>('article[data-testid="chat-message"]')
      const last = articles[articles.length - 1]
      if (!last) return
      const col = el.querySelector<HTMLElement>("[data-scroll-pad]")
      if (col) {
        const pad = Math.max(0, el.clientHeight - last.offsetHeight)
        col.style.paddingBottom = `${pad}px`
      }
      const TOP_INSET = readChatThreadTopInsetPx()
      const delta = last.getBoundingClientRect().top - el.getBoundingClientRect().top - TOP_INSET
      el.scrollTop += delta
    })
  }

  const centeredLayout = createMemo(() => {
    if (health().state !== "ok") return false
    const sid = chat.selectedSessionId()
    if (!sid) return true
    if (chat.messages.state === "errored") return false
    if (messagesInitialLoad()) return true
    const n = messageListSafe()?.length ?? 0
    if (chat.sending()) return false
    if (n > 0) return false
    return true
  })

  const showCenterComposer = createMemo(() => {
    if (health().state !== "ok") return false
    if (!centeredLayout()) return false
    const sid = chat.selectedSessionId()
    if (sid && messagesInitialLoad()) return false
    return true
  })

  const showBottomComposer = createMemo(() => health().state === "ok" && !centeredLayout())

  createEffect(
    on(
      () => chat.selectedSessionId(),
      () => {
        const el = chatScrollRoot()
        const col = el?.querySelector<HTMLElement>("[data-scroll-pad]")
        if (col) col.style.paddingBottom = "0px"
      },
    ),
  )

  createEffect(
    on(
      () => ({
        sid: chat.selectedSessionId(),
        centered: centeredLayout(),
        sig: messagesScrollSig(messageListSafe()),
        initialLoad: messagesInitialLoad(),
        scrollRoot: chatScrollRootEl(),
      }),
      (deps) => {
        if (!deps.sid || deps.centered) return
        if (deps.initialLoad) return
        scrollLastMessageToTop()
      },
    ),
  )

  const { sendPromptText, attachmentNoticeFor } = usePromptSend({
    enterprise: enterpriseRequired,
    models,
    chatAgents,
    chat,
    catalogue,
    health,
    scrollLastMessageToTop,
  })

  async function onSend() {
    await sendPromptText(draft(), {
      files: pendingAttachments(),
      onCommitted: () => {
        setDraft("")
        setPendingAttachments([])
      },
    })
  }

  const [voiceNoteOpen, setVoiceNoteOpen] = createSignal(false)
  const [liveVoiceOpen, setLiveVoiceOpen] = createSignal(false)

  function appendToDraft(text: string) {
    setDraft((d) => (d ? `${d} ${text}`.trim() : text.trim()))
  }

  async function onVoiceNoteSubmit(payload: VoiceNoteSubmitPayload) {
    setVoiceNoteOpen(false)
    if (!payload.transcript.trim()) return
    await sendPromptText(payload.transcript, { tag: "voice-note" })
  }

  async function onLiveVoicePrompt(prompt: string): Promise<string> {
    const result = await sendPromptText(prompt)
    return result.reply
  }

  const composerPlaceholder = createMemo(() =>
    composerPlaceholderForChat(health().state === "ok", chatAgents.selection(), agentListSafe()),
  )

  const composerDisabled = () => health().state !== "ok" || chat.sending()

  const composerToolbar = createMemo(() => {
    if (health().state !== "ok") return undefined
    const effective = composerEffectiveModel()
    return (
      <>
        <ComposerContextUsage
          promptTokens={composerPromptTokens}
          contextLimit={composerContextLimit}
          disabled={() => composerDisabled() || !chat.selectedSessionId()}
          compacting={() => chat.compacting()}
          onSummarize={
            effective
              ? () => {
                  void chat.summarizeSession({
                    providerId: effective.providerId,
                    modelId: effective.modelId,
                  })
                }
              : undefined
          }
        />
        <ModelPicker variant="composer" enterprise={enterprise} models={models} />
      </>
    )
  })

  const composerStagedAttachments = createMemo(() => {
    if (pendingAttachments().length === 0) return undefined
    return (
      <For each={pendingAttachments()}>
        {(file, index) => <ComposerStagedAttachment file={file} onRemove={() => removeComposerAttachment(index())} />}
      </For>
    )
  })

  const composerLeading = createMemo(() => {
    if (health().state !== "ok") return undefined
    return (
      <>
        <input
          ref={(el) => {
            attachmentFileInputEl = el ?? undefined
          }}
          type="file"
          class="hidden"
          multiple
          accept="text/plain,image/*,application/pdf,.txt,.pdf"
          onChange={(e) => {
            addComposerAttachments(e.currentTarget.files)
            e.currentTarget.value = ""
          }}
        />
        <ComposerAddMenu
          disabled={composerDisabled()}
          onAddFiles={() => attachmentFileInputEl?.click()}
          styleChoice={composerStyle}
          setStyleChoice={persistComposerStyle}
          projects={personaProjects.projects()}
          onCreateProject={(name) => personaProjects.addProject(name)}
        />
        <AgentPicker agents={chatAgents} variant="composer" />
        <ComposerToolsMenu
          disabled={composerDisabled}
          webSearchPolicy={webSearchPolicyView()}
          webSearchEnabled={composerWebSearchEnabled}
          setWebSearchEnabled={persistComposerWebSearch}
          renderExtensionSection={
            extensionToolsSection()
              ? () => <Dynamic component={extensionToolsSection()} host={enterpriseHost} disabled={composerDisabled} />
              : undefined
          }
        />
      </>
    )
  })

  const composerSendLeading = createMemo(() => {
    if (health().state !== "ok") return undefined
    return (
      <ComposerVoiceControls
        disabled={composerDisabled}
        onTranscript={appendToDraft}
        onOpenVoiceNote={() => setVoiceNoteOpen(true)}
        onOpenLiveVoice={() => setLiveVoiceOpen(true)}
      />
    )
  })

  const composerHasAttachments = () => pendingAttachments().length > 0

  const AppComposer = (layout: { compactFooter?: boolean; resizable?: boolean }) => (
    <ChatComposer
      draft={draft}
      setDraft={setDraft}
      slashItems={slashMenuItems}
      sending={() => chat.sending()}
      onSend={() => void onSend()}
      onStop={() => chat.abortStreaming()}
      onAddFiles={addComposerAttachments}
      disabled={composerDisabled}
      placeholder={composerPlaceholder()}
      flowError={chat.flowError}
      dlpNotice={chat.dlpNotice}
      compactionNotice={chat.compactionNotice}
      budgetNotice={chat.budgetNotice}
      attachmentNotice={chat.attachmentNotice}
      composerHint={mcpComposerHint}
      sealedUnavailableCount={chat.sealedUnavailableSessionCount}
      onPurgeUnavailable={() => void chat.purgeUnavailableSessions()}
      purgingUnavailable={chat.purgingSealed}
      health={health}
      healthOfflineDetail={healthOfflineDetail}
      serverUrl={serverUrl}
      retryHealth={retryHealth}
      toolbar={composerToolbar()}
      leadingToolbar={composerLeading()}
      sendLeadingToolbar={composerSendLeading()}
      stagedRow={composerStagedAttachments()}
      hasAttachments={composerHasAttachments}
      subagentRuns={chat.subagentRuns}
      agentOptions={() => agentListSafe() ?? []}
      compactFooter={layout.compactFooter}
      resizable={layout.resizable}
    />
  )

  createEffect(() => {
    if (!detailsPopoverOpen() && !collapsedProjectsOpen() && !userProfileOpen()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDetailsPopoverOpen(false)
        setCollapsedProjectsOpen(false)
        setUserProfileOpen(false)
      }
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  return (
    <div class="webui-chat-theme flex h-dvh w-full bg-background text-foreground" data-webui-theme={theme()}>
      <Show when={shortcutsHelpOpen()}>
        <ShortcutsHelpDialog onClose={() => setShortcutsHelpOpen(false)} />
      </Show>
      <AppSidebar
        enterprise={enterpriseRequired}
        chat={chat}
        sessions={sessionList}
        layout={layout}
        personaProjects={personaProjects}
        personaProjectLabels={personaProjectLabels}
        health={health}
        serverUrl={serverUrl}
        sidebarBrand={sidebarBrand}
        sidebarLogoCollapsedSrc={sidebarLogoCollapsedSrc}
        extensionSidebarLinks={extensionSidebarLinks}
        navigateToRoute={navigateToRoute}
      />

      <main class="flex min-w-0 flex-1 flex-col bg-card">
        <div class="relative flex min-h-0 flex-1 flex-col bg-card">
          <Show when={health().state === "ok"}>
            <ChatComposerContextIndicators
              modelLabel={composerContextModelLabel}
              modelProviderId={composerContextModelProviderId}
              modelTitle={composerContextModelTitle}
              webSearchEnabled={composerWebSearchEnabled}
              extensionIndicator={
                extensionIndicator() ? <Dynamic component={extensionIndicator()} host={enterpriseHost} /> : undefined
              }
            />
          </Show>
          <Show when={centeredLayout()}>
            <div class="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div class="webui-chat-hero flex min-h-0 flex-1 flex-col overflow-hidden bg-card px-4 pb-12 pt-6">
                <HeroBackdrop />
                <div class="flex min-h-0 flex-1 flex-col items-center justify-center">
                  <Show when={!chat.selectedSessionId()}>
                    <div
                      class="webui-chat-content-width flex w-full flex-row items-center justify-center gap-3 px-1 sm:gap-4"
                      classList={{
                        "mb-10": (sessionListSafe()?.length ?? 0) === 0,
                        "mb-3": (sessionListSafe()?.length ?? 0) > 0,
                      }}
                    >
                      <SidebarLogoMark src={sidebarLogoCollapsedSrc} decorative size="heroMark" />
                      <h1 class="min-w-0 text-balance break-words text-center text-[1.75rem] font-medium leading-relaxed tracking-tight text-foreground">
                        {heroHeadline()}
                      </h1>
                    </div>
                    <Show when={(sessionListSafe()?.length ?? 0) > 0}>
                      <p class="webui-chat-content-width mx-auto mb-10 text-center type-body text-subtle-foreground">
                        Select a chat or create a new one.
                      </p>
                    </Show>
                  </Show>
                  <Show when={!!chat.selectedSessionId() && messagesInitialLoad()}>
                    <p class="mb-6 type-body text-subtle-foreground">Loading messages…</p>
                  </Show>
                  <Show
                    when={!!chat.selectedSessionId() && chat.messages.state !== "errored" && !messagesInitialLoad()}
                  >
                    <div class="webui-chat-content-width mb-10 flex w-full flex-row items-center justify-center gap-3 px-1 sm:gap-4">
                      <SidebarLogoMark src={sidebarLogoCollapsedSrc} decorative size="heroMark" />
                      <h1 class="min-w-0 text-balance break-words text-center text-[1.75rem] font-medium leading-relaxed tracking-tight text-foreground">
                        {heroHeadline()}
                      </h1>
                    </div>
                  </Show>
                  <Show when={showCenterComposer()}>
                    <AppComposer compactFooter />
                  </Show>
                </div>
              </div>
            </div>
          </Show>

          <Show when={!centeredLayout()}>
            <div class="relative flex min-h-0 min-w-0 flex-1 flex-col bg-card">
              <div
                id={WEBUI_CHAT_MESSAGES_ID}
                ref={(el) => {
                  setChatScrollRootEl(el ?? undefined)
                }}
                class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-card"
                data-testid="chat-message-list"
                role="log"
                aria-relevant="additions"
              >
                <Show when={chat.selectedSessionId()}>
                  <Show when={chat.messages.state === "errored"}>
                    <div class="webui-chat-content-width mx-auto px-4 py-6">
                      <p class="type-body text-muted-foreground">Could not load messages.</p>
                    </div>
                  </Show>
                  <Show when={chat.messages.state !== "errored"}>
                    <Show
                      when={messagesInitialLoad()}
                      fallback={
                        <div
                          class="webui-chat-content-width webui-chat-thread-scroll-pad mx-auto flex w-full flex-col gap-3"
                          data-scroll-pad
                        >
                          <For each={messageListSafe() ?? []}>
                            {(row, index) => (
                              <ChatMessageRow
                                row={row}
                                index={index}
                                chat={chat}
                                models={models}
                                assistantFeedback={assistantFeedback}
                                setAssistantFeedback={setAssistantFeedback}
                                editingMessageId={editingMessageId}
                                editDraft={editDraft}
                                setEditDraft={setEditDraft}
                                beginEdit={beginEdit}
                                cancelEdit={cancelEdit}
                                commitEdit={commitEdit}
                                scrollLastMessageToTop={scrollLastMessageToTop}
                                messageListSafe={messageListSafe}
                              />
                            )}
                          </For>
                          <Show when={chat.sending()}>
                            <div
                              class="flex w-full justify-start"
                              data-message-role="status"
                              data-testid="chat-message-status"
                              role="status"
                              aria-live="polite"
                            >
                              <ThinkingIndicator
                                logoSrc={sidebarLogoCollapsedSrc()}
                                label={chat.activityStatusLabel() ?? undefined}
                                detail={chat.activityStatusDetail() ?? undefined}
                              />
                            </div>
                            <ToolApprovalPrompts
                              approvals={chat.pendingApprovals}
                              decide={chat.decideToolApproval}
                              dismiss={chat.dismissApproval}
                            />
                          </Show>
                        </div>
                      }
                    >
                      <div class="webui-chat-content-width mx-auto px-4 py-6">
                        <p class="type-body-sm text-subtle-foreground">Loading messages…</p>
                      </div>
                    </Show>
                  </Show>
                </Show>
              </div>

              <Show when={showBottomComposer()}>
                <div class="shrink-0 bg-card p-3">
                  <AppComposer resizable />
                </div>
              </Show>
            </div>
          </Show>

          <Show when={health().state !== "ok"}>
            <div class="shrink-0 bg-card p-3">
              <AppComposer resizable />
            </div>
          </Show>
        </div>
      </main>

      <VoiceNoteDialog
        open={voiceNoteOpen}
        onClose={() => setVoiceNoteOpen(false)}
        onSubmit={(payload) => void onVoiceNoteSubmit(payload)}
      />
      <LiveVoiceOverlay
        open={liveVoiceOpen}
        onClose={() => setLiveVoiceOpen(false)}
        onSpeakPrompt={onLiveVoicePrompt}
        externalStatus={() => (chat.sending() ? "thinking" : "idle")}
      />
    </div>
  )
}
