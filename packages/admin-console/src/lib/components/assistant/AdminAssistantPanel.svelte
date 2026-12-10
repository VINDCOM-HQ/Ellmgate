<script lang="ts">
  import { quotaRefusalText } from "./assistant-quota"
  import { assistantRefusalText } from "./assistant-refusal"
  import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
  import { ContextPolicy } from "@vindcom/platform-core/schemas/context-policy"
  import { onDestroy, onMount, tick } from "svelte"
  import { page } from "$app/state"
  import { buildTopBarBreadcrumbs } from "#lib/sidebar-nav.ts"
  import AssistantMarkdown from "./AssistantMarkdown.svelte"
  import AssistantComposerBar from "./AssistantComposerBar.svelte"
  import AssistantSessionBar from "./AssistantSessionBar.svelte"
  import {
    modelSelectionKey,
    selectedModelFromKey,
    type AssistantStatus,
  } from "./assistant-composer-types"
  import { contextUsagePercent } from "./assistant-context-usage"
  import { assistantClient } from "./assistant-client"
  import { openAssistantEvents, waitFor, type AssistantEventStream } from "./assistant-event-stream"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import {
    appendErrorMessage,
    applyAssistantEvent,
    confirmUserMessage,
    createAssistantChatState,
    hydrateChatState,
    isTerminalEvent,
    latestPromptTokens,
    registerPendingUserMessage,
    settleStreaming,
    type AssistantChatState,
  } from "./assistant-sse"
  import { buildConsoleAssistantSetupGuide } from "#lib/console-assistant-status-hints.ts"
  import { CONSOLE_ASSISTANT_CHANGED_EVENT } from "#lib/console-assistant-events.ts"
  import {
    clearConsoleAssistantSessionId,
    readConsoleAssistantSessionId,
    writeConsoleAssistantSessionId,
    readConsoleAssistantWidth,
    writeConsoleAssistantWidth,
  } from "#lib/console-assistant-session.ts"
  import { ArrowUp, Bot, Loader2, Settings, Square, X } from "@lucide/svelte"
  import "./assistant-chat.css"

  const SESSION_FAILED = "Could not start assistant session."
  const TURN_FAILED = "Assistant request failed"
  const suggestions: readonly string[] = []
  const assistantPageTitle: string | undefined = undefined

  let {
    open = $bindable(false),
  }: {
    open?: boolean
  } = $props()

  let status = $state<AssistantStatus | null>(null)
  let loadingStatus = $state(true)
  let sessionId = $state<string | null>(null)
  let sessionList = $state<AssistantApi.Session[]>([])
  let historyListVisible = $state(false)
  let historyOpen = $state(false)
  let loadingConversation = $state(false)
  let sessionNotice = $state<string | null>(null)
  let chatEvents = $state<AssistantChatState>(createAssistantChatState())
  let messages = $derived(chatEvents.messages)
  let draft = $state("")
  let sending = $state(false)
  let busy = $state(false)
  let activeTurnId = $state<string | null>(null)
  let compactionTurnId = $state<string | null>(null)
  let activeTool = $state<string | null>(null)
  let selectedModelKey = $state("")
  let promptTokens = $state(0)
  let compactionNotice = $state<string | null>(null)
  let compacting = $state(false)
  let eventStream: AssistantEventStream | null = null
  let restoreTask: Promise<void> | null = null
  let messagesEl = $state<HTMLElement | null>(null)
  let hasLoadedAssistantStatus = false

  const MIN_PANEL_WIDTH = 384
  const DEFAULT_PANEL_WIDTH = 512
  const PANEL_MAX_VIEWPORT_RATIO = 0.9
  let panelWidth = $state(DEFAULT_PANEL_WIDTH)
  let resizing = $state(false)

  function maxPanelWidth(): number {
    if (typeof window === "undefined") return DEFAULT_PANEL_WIDTH
    return Math.max(MIN_PANEL_WIDTH, Math.floor(window.innerWidth * PANEL_MAX_VIEWPORT_RATIO))
  }

  function clampPanelWidth(width: number): number {
    return Math.min(Math.max(width, MIN_PANEL_WIDTH), maxPanelWidth())
  }

  function handleResizeStart(event: PointerEvent): void {
    event.preventDefault()
    resizing = true
    const target = event.currentTarget as HTMLElement
    target.setPointerCapture(event.pointerId)
  }

  function handleResizeMove(event: PointerEvent): void {
    if (!resizing || typeof window === "undefined") return
    const inset = 12
    panelWidth = clampPanelWidth(window.innerWidth - event.clientX - inset)
  }

  function handleResizeEnd(event: PointerEvent): void {
    if (!resizing) return
    resizing = false
    const target = event.currentTarget as HTMLElement
    if (target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId)
    }
    if (tenantId) writeConsoleAssistantWidth(tenantId, panelWidth)
  }

  function handleResizeKeydown(event: KeyboardEvent): void {
    const step = event.shiftKey ? 64 : 16
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      panelWidth = clampPanelWidth(panelWidth + step)
    } else if (event.key === "ArrowRight") {
      event.preventDefault()
      panelWidth = clampPanelWidth(panelWidth - step)
    } else {
      return
    }
    if (tenantId) writeConsoleAssistantWidth(tenantId, panelWidth)
  }

  const breadcrumbs = $derived(buildTopBarBreadcrumbs(page.url.pathname))
  const tenantId = $derived(page.data.tenantId as string | null)
  const canSend = $derived(Boolean(status?.ready && draft.trim().length > 0 && !sending))
  const showStop = $derived(busy || sending)
  const selectedModel = $derived(
    status?.ready ? selectedModelFromKey(status.models, selectedModelKey) : null,
  )
  const contextUsage = $derived(
    selectedModel ? contextUsagePercent(promptTokens, selectedModel.contextLimit) : null,
  )
  const showContextWarning = $derived(contextUsage !== null && contextUsage >= 75)
  const isAdmin = $derived(page.data.permissionFlags?.manage_platform === true)
  const setupGuide = $derived(
    status && !status.ready
      ? buildConsoleAssistantSetupGuide(status.reason, isAdmin)
      : null,
  )
  const headerInlineMessages = $derived(
    loadingStatus || setupGuide !== null || messages.length === 0,
  )

  function failureMessage(error: unknown, fallback: string): string {
    const quota = quotaRefusalText(error, (iso) => new Date(iso).toLocaleString())
    if (quota) return quota
    const refusal = assistantRefusalText(error)
    if (refusal) return refusal
    return error instanceof Error && error.message ? error.message : fallback
  }

  async function scrollToBottom(): Promise<void> {
    await tick()
    if (!messagesEl) return
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function blockedStatus(): AssistantStatus {
    return { ready: false, licensed: false, reason: "misconfigured", personaName: null }
  }

  function preferredModelKey(ready: AssistantApi.ReadyStatus): string {
    const preferredKey = modelSelectionKey(ready.providerId, ready.modelId)
    if (ready.models.some((model) => modelSelectionKey(model.providerId, model.modelId) === preferredKey)) {
      return preferredKey
    }
    const first = ready.models[0]
    return first ? modelSelectionKey(first.providerId, first.modelId) : preferredKey
  }

  async function loadStatus(options?: { showLoader?: boolean }): Promise<void> {
    const showLoader = options?.showLoader ?? !hasLoadedAssistantStatus
    if (showLoader) loadingStatus = true
    try {
      const next = await assistantClient.status()
      status = next
      if (next.ready) selectedModelKey = preferredModelKey(next)
    } catch {
      status = blockedStatus()
    } finally {
      hasLoadedAssistantStatus = true
      if (showLoader) loadingStatus = false
    }
  }

  function refreshStatusIfOpen(): void {
    if (!open) return
    void loadStatus({ showLoader: false })
  }

  function selectedModelRef(): AssistantApi.ModelRef | undefined {
    if (!status?.ready) return undefined
    const model = selectedModelFromKey(status.models, selectedModelKey)
    return model ? { providerId: model.providerId, modelId: model.modelId } : undefined
  }

  async function loadConversation(activeSessionId: string): Promise<void> {
    const rows = await assistantClient.messages(activeSessionId)
    chatEvents = hydrateChatState(rows)
    promptTokens = latestPromptTokens(rows)
    await scrollToBottom()
  }

  async function openStoredSession(activeSessionId: string): Promise<boolean> {
    loadingConversation = true
    try {
      await loadConversation(activeSessionId)
      sessionId = activeSessionId
      return true
    } catch {
      sessionNotice = "Could not open that chat. Try again."
      return false
    } finally {
      loadingConversation = false
    }
  }

  async function refreshSessions(): Promise<AssistantApi.Session[]> {
    try {
      const rows = await assistantClient.sessions()
      sessionList = rows
      return rows
    } catch {
      sessionList = []
      return []
    }
  }

  function rememberSession(activeSessionId: string): void {
    if (tenantId) writeConsoleAssistantSessionId(tenantId, activeSessionId)
  }

  function forgetOpenSession(): void {
    sessionId = null
    chatEvents = createAssistantChatState()
    promptTokens = 0
    if (tenantId) clearConsoleAssistantSessionId(tenantId)
  }

  async function restorePersistedSession(): Promise<void> {
    if (!tenantId) return
    const rows = await refreshSessions()
    const storedSessionId = readConsoleAssistantSessionId(tenantId)
    const stored = storedSessionId && rows.some((row) => row.id === storedSessionId) ? storedSessionId : null
    if (stored && (await openStoredSession(stored))) return
    if (storedSessionId) clearConsoleAssistantSessionId(tenantId)
    const latest = rows[0]
    if (latest && (await openStoredSession(latest.id))) rememberSession(latest.id)
  }

  async function startNewSession(): Promise<void> {
    if (busy || sending || compacting) return
    if (sessionId && messages.length === 0) return
    try {
      const session = await assistantClient.createSession({ title: "Console assistant", model: selectedModelRef() })
      sessionId = session.id
      chatEvents = createAssistantChatState()
      promptTokens = 0
      sessionNotice = "New chat."
      rememberSession(session.id)
      await refreshSessions()
    } catch {
      sessionNotice = "Could not start a new chat. Try again."
    }
  }

  async function chooseSession(nextSessionId: string): Promise<void> {
    if (busy || sending || compacting || nextSessionId === sessionId) return
    if (await openStoredSession(nextSessionId)) rememberSession(nextSessionId)
  }

  async function clearOpenSession(): Promise<void> {
    if (!sessionId || busy || sending || compacting) return
    try {
      await assistantClient.clearSession(sessionId)
    } catch {
      sessionNotice = "Could not clear this chat. Try again."
      return
    }
    chatEvents = createAssistantChatState()
    promptTokens = 0
    sessionNotice = "Chat cleared. The chat is still in History."
    await refreshSessions()
  }

  async function renameSession(targetId: string, title: string): Promise<void> {
    try {
      const updated = await assistantClient.renameSession(targetId, title)
      sessionList = sessionList.map((row) => (row.id === updated.id ? { ...row, title: updated.title } : row))
      sessionNotice = "Chat renamed."
    } catch {
      sessionNotice = "Could not rename this chat. Try again."
    }
  }

  async function deleteSession(targetId: string): Promise<void> {
    if (busy || sending || compacting) return
    try {
      await assistantClient.deleteSession(targetId)
    } catch {
      sessionNotice = "Could not delete this chat. Try again."
      return
    }
    sessionNotice = "Chat deleted."
    const rows = (await refreshSessions()).filter((row) => row.id !== targetId)
    sessionList = rows
    if (targetId !== sessionId) return
    const next = rows[0]
    if (next && (await openStoredSession(next.id))) {
      rememberSession(next.id)
      return
    }
    forgetOpenSession()
  }

  async function ensureSession(): Promise<string> {
    if (restoreTask) await restoreTask
    if (sessionId) return sessionId
    const session = await assistantClient.createSession({ title: "Console assistant", model: selectedModelRef() })
    sessionId = session.id
    promptTokens = 0
    if (tenantId) writeConsoleAssistantSessionId(tenantId, session.id)
    return session.id
  }

  function syncChatEvents(next: AssistantChatState): void {
    chatEvents = next
    void scrollToBottom()
  }

  function finishTurn(turnId: string): void {
    if (turnId === activeTurnId) {
      activeTurnId = null
      busy = false
      activeTool = null
    }
    if (turnId === compactionTurnId) {
      compactionTurnId = null
      compacting = false
    }
    void refreshSessions()
  }

  function trackTurnState(event: AssistantApi.Event): void {
    switch (event.type) {
      case "session.turn.started":
        if (event.kind === "message") busy = true
        return
      case "session.tool.started":
        activeTool = event.toolName
        return
      case "message.completed": {
        const tokens = AssistantApi.promptTokensOf(event.usage)
        if (tokens > 0) promptTokens = tokens
        return
      }
      case "session.context.compacted":
        promptTokens = event.promptTokensAfter
        compactionNotice = ContextPolicy.COMPACTED_NOTICE
        return
      case "session.turn.finished":
      case "session.turn.failed":
      case "session.turn.cancelled":
        finishTurn(event.turnId)
        return
      default:
        return
    }
  }

  function handleAssistantEvent(event: AssistantApi.Event): void {
    if (event.sessionId !== sessionId) return
    trackTurnState(event)
    syncChatEvents(applyAssistantEvent(chatEvents, event, sessionId))
    if (isTerminalEvent(event)) activeTool = null
  }

  function resyncConversation(): void {
    if (!sessionId) return
    void loadConversation(sessionId).catch(() => undefined)
  }

  function connectEvents(): void {
    if (eventStream) return
    eventStream = openAssistantEvents(
      { fetch: consoleFetch, wait: waitFor },
      { onEvent: handleAssistantEvent, onResync: resyncConversation },
    )
  }

  async function sendMessage(textOverride?: string): Promise<void> {
    const text = (textOverride ?? draft).trim()
    if (!text || sending || !status?.ready) return

    sending = true
    if (!textOverride) draft = ""
    const clientMessageId = crypto.randomUUID()
    syncChatEvents(registerPendingUserMessage(chatEvents, clientMessageId, text))

    try {
      const activeSessionId = await ensureSession().catch((error: unknown) => {
        syncChatEvents(appendErrorMessage(chatEvents, crypto.randomUUID(), failureMessage(error, SESSION_FAILED)))
        return null
      })
      if (!activeSessionId) return
      busy = true
      const accepted = await assistantClient.startTurn(activeSessionId, {
        text,
        model: selectedModelRef(),
        context: {
          route: page.url.pathname,
          breadcrumbs: breadcrumbs.map((crumb) => crumb.label),
          pageTitle: assistantPageTitle ?? breadcrumbs.at(-1)?.label,
        },
      })
      activeTurnId = accepted.turnId
      syncChatEvents(confirmUserMessage(chatEvents, clientMessageId, accepted.userMessageId))
    } catch (error) {
      busy = false
      activeTool = null
      syncChatEvents(
        appendErrorMessage(settleStreaming(chatEvents), crypto.randomUUID(), failureMessage(error, TURN_FAILED)),
      )
    } finally {
      sending = false
    }
  }

  async function abortGeneration(): Promise<void> {
    if (!sessionId || !activeTurnId) return
    const turnId = activeTurnId
    await assistantClient.cancelTurn(sessionId, turnId).catch(() => undefined)
    finishTurn(turnId)
    syncChatEvents(settleStreaming(chatEvents))
  }

  function handleComposerKeydown(event: KeyboardEvent): void {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      void sendMessage()
    }
  }

  function handleSuggestionClick(suggestion: string): void {
    void sendMessage(suggestion)
  }

  async function summarizeContext(): Promise<void> {
    if (compacting || !status?.ready || busy || sending) return
    compacting = true
    try {
      const activeSessionId = await ensureSession()
      const accepted = await assistantClient.startCompaction(activeSessionId)
      compactionTurnId = accepted.turnId
    } catch {
      compacting = false
      sessionNotice = "Could not shorten this chat. Try again."
    }
  }

  function handlePanelKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !open || event.defaultPrevented) return
    open = false
  }

  function handleWindowResize(): void {
    panelWidth = clampPanelWidth(panelWidth)
  }

  onMount(() => {
    void loadStatus()
    restoreTask = restorePersistedSession()
    connectEvents()
    if (typeof window !== "undefined") {
      window.addEventListener(CONSOLE_ASSISTANT_CHANGED_EVENT, refreshStatusIfOpen)
      window.addEventListener("resize", handleWindowResize)
      window.addEventListener("keydown", handlePanelKeydown)
      if (tenantId) {
        const storedWidth = readConsoleAssistantWidth(tenantId)
        if (storedWidth !== null) panelWidth = clampPanelWidth(storedWidth)
      }
    }
  })

  onDestroy(() => {
    eventStream?.close()
    eventStream = null
    if (typeof window !== "undefined") {
      window.removeEventListener(CONSOLE_ASSISTANT_CHANGED_EVENT, refreshStatusIfOpen)
      window.removeEventListener("resize", handleWindowResize)
      window.removeEventListener("keydown", handlePanelKeydown)
    }
  })

  $effect(() => {
    if (typeof window === "undefined" || !open) return
    page.url.pathname
    void loadStatus({ showLoader: !hasLoadedAssistantStatus })
    void scrollToBottom()
  })

  $effect(() => {
    if (typeof window === "undefined") return
    void messages.length
    void scrollToBottom()
  })
</script>

<aside
  class="console-assistant-chat sidebar-bg fixed right-0 top-0 bottom-0 z-40 m-[var(--app-inset)] flex flex-col overflow-hidden rounded-[var(--app-panel-radius)] border border-[var(--ellmgate-border)] shadow-2xl transition-transform duration-200 ease-out max-w-[calc(100vw_-_2_*_var(--app-inset))] {open
    ? 'translate-x-0'
    : 'pointer-events-none translate-x-[calc(100%_+_var(--app-inset))]'}"
  style="width: {panelWidth}px"
  aria-label="Console assistant"
  aria-hidden={!open}
>
  {#if open}
    <div
      class="console-assistant-resize-handle"
      class:console-assistant-resize-handle--active={resizing}
      role="slider"
      aria-orientation="vertical"
      aria-label="Resize assistant panel"
      aria-valuemin={MIN_PANEL_WIDTH}
      aria-valuemax={maxPanelWidth()}
      aria-valuenow={Math.round(panelWidth)}
      tabindex="0"
      onpointerdown={handleResizeStart}
      onpointermove={handleResizeMove}
      onpointerup={handleResizeEnd}
      onpointercancel={handleResizeEnd}
      onkeydown={handleResizeKeydown}
    ></div>

    <button
      type="button"
      class="console-assistant-close-float"
      onclick={() => {
        open = false
      }}
      aria-label="Close assistant"
    >
      <X class="h-4 w-4" />
    </button>

    {#if status?.ready && !loadingStatus && !setupGuide}
      <AssistantSessionBar
        sessions={sessionList}
        activeId={sessionId}
        busy={busy || sending || compacting}
        canClear={messages.length > 0}
        canStart={!sessionId || messages.length > 0}
        bind:listVisible={historyListVisible}
        bind:historyOpen
        onNew={() => {
          void startNewSession()
        }}
        onChoose={(nextSessionId) => {
          void chooseSession(nextSessionId)
        }}
        onClear={() => {
          void clearOpenSession()
        }}
        onDelete={(targetId) => {
          void deleteSession(targetId)
        }}
        onRename={(targetId, title) => {
          void renameSession(targetId, title)
        }}
      />
    {/if}

    <div class="console-assistant-thread">
    <div
      class="console-assistant-messages"
      class:console-assistant-messages--under-bar={status?.ready === true && !loadingStatus && !setupGuide}
      class:console-assistant-messages--header-inline={headerInlineMessages}
      inert={historyListVisible}
      bind:this={messagesEl}
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
    >
      {#if sessionNotice}
        <div class="console-assistant-compaction-notice" role="status">{sessionNotice}</div>
      {/if}
      {#if loadingStatus}
        <div class="console-assistant-status">
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
          Loading assistant…
        </div>
      {:else if setupGuide}
        <div class="console-assistant-setup">
          <h3 class="console-assistant-setup-title">{setupGuide.title}</h3>
          <p class="console-assistant-setup-summary">{setupGuide.summary}</p>
          <ol class="console-assistant-setup-steps">
            {#each setupGuide.steps as step}
              <li>{step}</li>
            {/each}
          </ol>
          <div class="console-assistant-setup-actions">
            {#if setupGuide.ctaLabel && setupGuide.ctaHref}
              <a class="console-assistant-setup-btn console-assistant-setup-btn--primary" href={setupGuide.ctaHref}>
                <Settings class="h-4 w-4" />
                {setupGuide.ctaLabel}
              </a>
            {/if}
            {#if setupGuide.secondaryCtaLabel && setupGuide.secondaryCtaHref}
              <a class="console-assistant-setup-btn" href={setupGuide.secondaryCtaHref}>
                {setupGuide.secondaryCtaLabel}
              </a>
            {/if}
          </div>
        </div>
      {:else if loadingConversation}
        <div class="console-assistant-status">
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
          Loading chat…
        </div>
      {:else if messages.length === 0}
        <div class="console-assistant-empty">
          <h3 class="console-assistant-empty-title">Console Assistant</h3>
          <p class="console-assistant-empty-copy">
            Ask about this page, usage trends, fleet health, or platform configuration. I can query read-only tenant
            data and recommend next steps.
          </p>
          <div class="console-assistant-suggestions">
            {#each suggestions as suggestion}
              <button
                type="button"
                class="console-assistant-suggestion"
                disabled={!status?.ready || sending}
                onclick={() => {
                  handleSuggestionClick(suggestion)
                }}
              >
                {suggestion}
              </button>
            {/each}
          </div>
        </div>
      {:else}
        {#if compactionNotice}
          <div class="console-assistant-compaction-notice" role="status">{compactionNotice}</div>
        {/if}
        {#each messages as message (message.id)}
          {#if message.role === "user" || message.streaming || message.error || message.text.trim()}
          <article
            class="console-assistant-message console-assistant-message--{message.role}"
            aria-label={message.role === "user" ? "User message" : "Assistant message"}
          >
            {#if message.role === "user"}
              <div class="console-assistant-user-bubble">{message.text}</div>
            {:else}
              <div class="console-assistant-assistant-body">
                {#if message.error}
                  <p class="console-assistant-error">{message.error}</p>
                {:else if message.text.trim()}
                  <AssistantMarkdown text={message.text} />
                {/if}
                {#if message.streaming && !message.error}
                  <div class="console-assistant-status mt-2">
                    <span class="console-assistant-thinking-dot"></span>
                    Thinking…
                  </div>
                {/if}
              </div>
            {/if}
          </article>
          {/if}
        {/each}
      {/if}

      {#if activeTool}
        <div class="console-assistant-status">
          <span class="console-assistant-thinking-dot"></span>
          Analyzing {activeTool.replaceAll("_", " ")}…
        </div>
      {/if}
    </div>

    <div class="console-assistant-composer" inert={historyListVisible}>
      <form
        onsubmit={(event) => {
          event.preventDefault()
          void sendMessage()
        }}
      >
        <div class="console-assistant-composer-shell">
          <textarea
            class="console-assistant-composer-input"
            rows="2"
            placeholder={status?.ready ? "Ask anything…" : "Assistant unavailable"}
            bind:value={draft}
            disabled={!status?.ready || sending}
            onkeydown={handleComposerKeydown}
          ></textarea>
          <div class="console-assistant-composer-footer">
            {#if status?.ready}
              <AssistantComposerBar
                models={status.models}
                bind:selectedKey={selectedModelKey}
                {promptTokens}
                disabled={!status.ready || sending || busy}
                {showContextWarning}
                {compacting}
                summarizeDisabled={messages.length === 0}
                onSummarize={summarizeContext}
              />
            {/if}
            <div class="console-assistant-composer-actions">
              {#if showStop}
                <button
                  type="button"
                  class="console-assistant-send-btn console-assistant-send-btn--active"
                  onclick={() => {
                    void abortGeneration()
                  }}
                  aria-label="Stop generation"
                >
                  <Square class="h-3.5 w-3.5 fill-current" />
                </button>
              {:else}
                <button
                  type="submit"
                  class="console-assistant-send-btn {canSend
                    ? 'console-assistant-send-btn--active'
                    : 'console-assistant-send-btn--idle'}"
                  disabled={!canSend}
                  aria-label="Send message"
                >
                  {#if sending}
                    <Loader2 class="h-4 w-4 animate-spin" />
                  {:else}
                    <ArrowUp class="h-4 w-4" />
                  {/if}
                </button>
              {/if}
            </div>
          </div>
        </div>
      </form>
    </div>
    {#if historyListVisible}
      <button
        type="button"
        class="console-assistant-thread-scrim"
        aria-label="Close history"
        onclick={() => {
          historyOpen = false
        }}
      ></button>
    {/if}
    </div>
  {/if}
</aside>

<button
  type="button"
  class="console-assistant-launcher {open ? 'console-assistant-launcher--hidden' : ''}"
  onclick={() => {
    open = true
  }}
  title={setupGuide ? setupGuide.title : "Open console assistant"}
  aria-label="Open console assistant"
  aria-hidden={open}
  tabindex={open ? -1 : 0}
>
  <Bot class="h-5 w-5" />
</button>
