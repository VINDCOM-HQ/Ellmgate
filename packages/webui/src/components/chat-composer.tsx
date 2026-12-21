import "@/styles/chat-surfaces.css"
import type { Accessor, JSX } from "solid-js"
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { SubagentTaskBadges } from "@/components/subagent-task-badges"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"
import { SlashCommandMenu, type SlashMenuItem } from "@/components/slash-command-menu"
import { SolarSendPlain2 } from "@/components/solar-linear-icons"
import { PolicyStopNotice } from "@/components/policy-stop-notice"
import type { PolicyChoice, PolicyStopView } from "@/utils/policy-turn-notice"
import { slashTokenAtCaret } from "@/utils/slash-token"
import type { WebuiHealth } from "@/app-helpers"
import {
  COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
  clampComposerTextareaHeight,
  composerTextareaMaxHeightPx,
  persistComposerTextareaMinHeight,
  readStoredComposerTextareaMinHeight,
  resolveComposerResizeHeight,
  syncComposerTextareaHeight,
} from "@/utils/composer-textarea-height"

export type ChatComposerProps = {
  draft: () => string
  setDraft: (v: string) => void
  sending: () => boolean
  onSend: () => void
  onStop?: () => void
  onAddFiles?: (files: FileList | File[] | null) => void
  disabled: () => boolean
  placeholder: string
  flowError: () => string | null
  dlpNotice?: () => string | null
  compactionNotice?: () => string | null
  budgetNotice?: () => string | null
  attachmentNotice?: () => string | null
  policyNotice?: () => string | null
  policyStop?: () => PolicyStopView | null
  policyBusy?: () => boolean
  onPolicyChoice?: (choice: PolicyChoice) => void
  toolsNotice?: () => string | null
  composerHint?: () => string | null
  sealedUnavailableCount?: () => number
  onPurgeUnavailable?: () => void
  purgingUnavailable?: () => boolean
  health: () => WebuiHealth
  healthOfflineDetail: () => string | undefined
  serverUrl: () => string
  retryHealth: () => void
  toolbar?: JSX.Element
  leadingToolbar?: JSX.Element
  sendLeadingToolbar?: JSX.Element
  stagedRow?: JSX.Element
  hasAttachments?: () => boolean
  compactFooter?: boolean
  resizable?: boolean
  slashItems?: () => SlashMenuItem[]
  subagentRuns?: Accessor<import("@/utils/subagent-runs").SubagentRun[]>
  agentOptions?: Accessor<import("@/types/agent-persona").ChatAgentOption[]>
}

export function ChatComposer(props: ChatComposerProps) {
  let textareaEl: HTMLTextAreaElement | undefined
  const [dragOver, setDragOver] = createSignal(false)
  const [textareaMinHeight, setTextareaMinHeight] = createSignal(
    props.resizable
      ? (readStoredComposerTextareaMinHeight() ?? COMPOSER_TEXTAREA_MIN_HEIGHT_PX)
      : COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
  )

  const [textareaMaxHeight, setTextareaMaxHeight] = createSignal(COMPOSER_TEXTAREA_MIN_HEIGHT_PX)
  const selectedHeight = () => clampComposerTextareaHeight(textareaMinHeight(), textareaMaxHeight())

  const sendActive = createMemo(() => {
    if (props.disabled() || props.health().state !== "ok" || props.sending()) return false
    const hasText = props.draft().trim().length > 0
    const hasFiles = props.hasAttachments?.() ?? false
    return hasText || hasFiles
  })

  function applyTextareaHeight(el: HTMLTextAreaElement) {
    syncComposerTextareaHeight(el, textareaMinHeight())
  }

  createEffect(() => {
    props.draft()
    textareaMinHeight()
    const el = textareaEl
    if (!el) return
    queueMicrotask(() => applyTextareaHeight(el))
  })

  onMount(() => {
    const onResize = () => {
      const el = textareaEl
      if (!el) return
      setTextareaMaxHeight(composerTextareaMaxHeightPx(el))
      applyTextareaHeight(el)
    }
    onResize()
    window.addEventListener("resize", onResize)
    onCleanup(() => window.removeEventListener("resize", onResize))
  })

  function onComposerResizePointerDown(e: PointerEvent) {
    if (!props.resizable) return
    e.preventDefault()
    const el = textareaEl
    if (!el) return
    const handle = e.currentTarget as HTMLDivElement
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(e.pointerId)
    const startY = e.clientY
    const startHeight = Math.max(el.getBoundingClientRect().height, textareaMinHeight())
    const maxPx = composerTextareaMaxHeightPx(el)

    const onMove = (ev: PointerEvent) => {
      const next = resolveComposerResizeHeight(startHeight, startY, ev.clientY, maxPx)
      setTextareaMinHeight(next)
      syncComposerTextareaHeight(el, next)
    }

    const onUp = (ev: PointerEvent) => {
      if (handle.hasPointerCapture(ev.pointerId)) {
        handle.releasePointerCapture(ev.pointerId)
      }
      handle.removeEventListener("pointermove", onMove)
      handle.removeEventListener("pointerup", onUp)
      handle.removeEventListener("pointercancel", onUp)
      persistComposerTextareaMinHeight(textareaMinHeight())
    }

    handle.addEventListener("pointermove", onMove)
    handle.addEventListener("pointerup", onUp)
    handle.addEventListener("pointercancel", onUp)
  }

  function resizeFromKeyboard(e: KeyboardEvent) {
    const el = textareaEl
    if (!el) return
    const targets: Record<string, number> = {
      ArrowUp: selectedHeight() + 24,
      ArrowDown: selectedHeight() - 24,
      Home: COMPOSER_TEXTAREA_MIN_HEIGHT_PX,
      End: textareaMaxHeight(),
    }
    const target = targets[e.key]
    if (typeof target !== "number") return
    e.preventDefault()
    const next = clampComposerTextareaHeight(target, textareaMaxHeight())
    setTextareaMinHeight(next)
    applyTextareaHeight(el)
    persistComposerTextareaMinHeight(next)
  }

  const [slashOpen, setSlashOpen] = createSignal(false)
  const [slashQuery, setSlashQuery] = createSignal("")
  const [slashActiveIndex, setSlashActiveIndex] = createSignal(0)

  const slashMatches = createMemo<SlashMenuItem[]>(() => {
    if (!slashOpen()) return []
    const items = props.slashItems?.() ?? []
    if (items.length === 0) return []
    const q = slashQuery().toLowerCase()
    const matched = q.length === 0 ? items : items.filter((it) => it.name.toLowerCase().includes(q))
    return matched.slice(0, 8)
  })
  const slashVisible = () => slashOpen() && slashMatches().length > 0

  function refreshSlash() {
    const el = textareaEl
    if (!el || (props.slashItems?.() ?? []).length === 0) {
      setSlashOpen(false)
      return
    }
    const tok = slashTokenAtCaret(el.value, el.selectionStart ?? el.value.length)
    if (!tok.active) {
      setSlashOpen(false)
      return
    }
    setSlashQuery(tok.query)
    setSlashActiveIndex(0)
    setSlashOpen(true)
  }

  function applySlash(item: SlashMenuItem) {
    const el = textareaEl
    if (!el) return
    const caret = el.selectionStart ?? el.value.length
    const tok = slashTokenAtCaret(el.value, caret)
    const start = tok.active ? tok.start : caret
    const end = tok.active ? tok.end : caret
    const insert = `/${item.name} `
    const next = el.value.slice(0, start) + insert + el.value.slice(end)
    props.setDraft(next)
    setSlashOpen(false)
    const newCaret = start + insert.length
    queueMicrotask(() => {
      el.focus()
      el.setSelectionRange(newCaret, newCaret)
      applyTextareaHeight(el)
    })
  }

  return (
    <div class="webui-chat-content-width mx-auto flex w-full flex-col gap-2">
      <Show when={props.flowError()}>
        <p class="type-body-sm text-muted-foreground" role="alert">
          {props.flowError()}
        </p>
      </Show>
      <Show when={!props.flowError() && props.composerHint?.()}>
        <p class="type-body-sm text-subtle-foreground" role="status">
          {props.composerHint?.()}
        </p>
      </Show>
      <Show
        when={props.policyStop?.()}
        fallback={
          <Show when={props.policyNotice?.()}>
            <p
              class="rounded-md border border-info bg-info-soft px-3 py-2 type-body-sm text-foreground"
              role="status"
              data-testid="policy-stop-notice"
            >
              {props.policyNotice?.()}
            </p>
          </Show>
        }
      >
        {(view) => (
          <PolicyStopNotice
            view={view()}
            busy={(props.policyBusy?.() ?? false) || props.sending()}
            onChoose={props.onPolicyChoice}
          />
        )}
      </Show>
      <Show when={props.compactionNotice?.()}>
        <p
          class="rounded-md border border-info bg-info-soft px-3 py-2 type-body-sm text-foreground"
          role="status"
          data-testid="compaction-notice"
        >
          {props.compactionNotice?.()}
        </p>
      </Show>
      <Show when={props.budgetNotice?.()}>
        <p
          class="rounded-md border border-info bg-info-soft px-3 py-2 type-body-sm text-foreground"
          role="status"
          data-testid="budget-notice"
        >
          {props.budgetNotice?.()}
        </p>
      </Show>
      <Show when={props.attachmentNotice?.()}>
        <p
          class="rounded-md border border-info bg-info-soft px-3 py-2 type-body-sm text-foreground"
          role="status"
          data-testid="attachment-notice"
        >
          {props.attachmentNotice?.()}
        </p>
      </Show>
      <Show when={props.toolsNotice?.()}>
        <p
          class="rounded-md border border-info bg-info-soft px-3 py-2 type-body-sm text-foreground"
          role="status"
          data-testid="tools-unavailable-notice"
        >
          {props.toolsNotice?.()}
        </p>
      </Show>
      <Show when={props.dlpNotice?.()}>
        <p class="webui-prompt-warning rounded-md border px-3 py-2 type-body-sm text-foreground" role="status">
          {props.dlpNotice?.()}
        </p>
      </Show>
      <Show when={(props.sealedUnavailableCount?.() ?? 0) > 0}>
        <div
          class="webui-prompt-warning flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 type-body-sm text-foreground"
          role="status"
        >
          <span>
            {(props.sealedUnavailableCount?.() ?? 0) === 1
              ? "1 chat has encrypted content that cannot be read"
              : `${props.sealedUnavailableCount?.() ?? 0} chats have encrypted content that cannot be read`}{" "}
            (often after an encryption key change). Message history in those chats cannot be recovered.
          </span>
          <button
            type="button"
            class="webui-prompt-warning-action shrink-0 rounded border px-2 py-1 type-label-sm disabled:opacity-50"
            disabled={props.purgingUnavailable?.() ?? false}
            onClick={() => props.onPurgeUnavailable?.()}
          >
            {props.purgingUnavailable?.() ? "Removing…" : "Remove unreadable chats"}
          </button>
        </div>
      </Show>
      <div class="webui-subagent-composer-stack relative">
        <SubagentTaskBadges runs={props.subagentRuns ?? (() => [])} agentOptions={props.agentOptions ?? (() => [])} />
        <div
          class="webui-composer-shell webui-prompt relative z-20"
          classList={{
            "webui-prompt--drag-over": dragOver() && !!props.onAddFiles,
            "webui-composer-shell--resizable": !!props.resizable,
          }}
          onDragOver={(e) => {
            if (!props.onAddFiles) return
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            if (!props.onAddFiles) return
            e.preventDefault()
            setDragOver(false)
            props.onAddFiles(e.dataTransfer?.files ?? null)
          }}
        >
          <Show when={props.resizable}>
            <div
              role="slider"
              tabIndex={0}
              aria-orientation="vertical"
              aria-valuemin={Math.round(Math.min(textareaMaxHeight(), COMPOSER_TEXTAREA_MIN_HEIGHT_PX))}
              aria-valuemax={Math.round(textareaMaxHeight())}
              aria-valuenow={Math.round(selectedHeight())}
              aria-valuetext={`${Math.round(selectedHeight())} pixels`}
              class="webui-composer-resize-handle"
              aria-label="Resize message composer"
              title="Drag or use the up and down arrow keys to resize"
              aria-keyshortcuts="ArrowUp ArrowDown"
              onKeyDown={resizeFromKeyboard}
              onPointerDown={onComposerResizePointerDown}
            />
          </Show>
          <Show when={slashVisible()}>
            <SlashCommandMenu
              items={slashMatches()}
              activeIndex={slashActiveIndex()}
              onSelect={(item) => applySlash(item)}
              onHover={(i) => setSlashActiveIndex(i)}
            />
          </Show>
          <textarea
            ref={(el) => {
              textareaEl = el ?? undefined
              if (el) queueMicrotask(() => applyTextareaHeight(el))
            }}
            class="webui-prompt-input webui-scroll type-body"
            aria-label="Message"
            placeholder={props.placeholder}
            rows={1}
            value={props.draft()}
            onInput={(e) => {
              const el = e.currentTarget
              props.setDraft(el.value)
              applyTextareaHeight(el)
              refreshSlash()
            }}
            onClick={() => refreshSlash()}
            onKeyUp={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                refreshSlash()
              }
            }}
            onBlur={() => setSlashOpen(false)}
            disabled={props.disabled()}
            onKeyDown={(e) => {
              if (e.isComposing) return
              if (slashVisible()) {
                const n = slashMatches().length
                if (e.key === "ArrowDown") {
                  e.preventDefault()
                  setSlashActiveIndex((i) => (i + 1) % n)
                  return
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault()
                  setSlashActiveIndex((i) => (i - 1 + n) % n)
                  return
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault()
                  const item = slashMatches()[slashActiveIndex()]
                  if (item) applySlash(item)
                  return
                }
                if (e.key === "Escape") {
                  e.preventDefault()
                  setSlashOpen(false)
                  return
                }
              }
              if (e.key !== "Enter" || e.shiftKey) return
              e.preventDefault()
              if (sendActive()) props.onSend()
            }}
            onPaste={(e) => {
              if (!props.onAddFiles) return
              const items = e.clipboardData?.items
              if (!items) return
              const files: File[] = []
              for (const it of items) {
                if (it.kind === "file") {
                  const f = it.getAsFile()
                  if (f) files.push(f)
                }
              }
              if (files.length > 0) {
                e.preventDefault()
                props.onAddFiles(files)
              }
            }}
          />
          <Show when={props.stagedRow}>
            <div class="flex w-full min-w-0 flex-wrap gap-2">{props.stagedRow}</div>
          </Show>
          <div class="webui-prompt-toolbar">
            <Show when={props.leadingToolbar}>
              <div class="webui-prompt-tools">{props.leadingToolbar}</div>
            </Show>
            <Show when={props.toolbar}>
              <div class="webui-prompt-selectors">{props.toolbar}</div>
            </Show>
            <div class="webui-prompt-submit">
              <Show when={props.sendLeadingToolbar}>
                <div class="webui-prompt-voice">{props.sendLeadingToolbar}</div>
              </Show>
              <div class="webui-composer-send-container flex items-center justify-center">
                <Show
                  when={props.sending() && props.onStop}
                  fallback={
                    <WebuiMessageActionTooltip label="Send message" placement="top">
                      <button
                        type="button"
                        class={`webui-composer-send-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed ${
                          sendActive() ? "webui-composer-send-btn--active" : "webui-composer-send-btn--idle"
                        }`}
                        disabled={!sendActive()}
                        aria-label="Send message"
                        onClick={() => props.onSend()}
                      >
                        <SolarSendPlain2 size={16} />
                      </button>
                    </WebuiMessageActionTooltip>
                  }
                >
                  <WebuiMessageActionTooltip label="Stop generating" placement="top">
                    <button
                      type="button"
                      class="webui-composer-send-btn webui-composer-send-btn--active flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors"
                      aria-label="Stop generating"
                      onClick={() => props.onStop?.()}
                    >
                      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                        <rect x="2" y="2" width="10" height="10" rx="2.5" fill="currentColor" />
                      </svg>
                    </button>
                  </WebuiMessageActionTooltip>
                </Show>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Show when={props.health().state !== "ok"}>
        <div
          class="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between"
          classList={{ "text-center sm:text-left": props.compactFooter }}
        >
          <div
            class="min-w-0 flex-1 text-11-regular text-subtle-foreground"
            classList={{ "mx-auto max-w-md": props.compactFooter }}
          >
            <Show when={props.health().state === "loading"}>
              <span>Connecting…</span>
            </Show>
            <Show when={props.health().state === "offline"}>
              <span>
                <span class="text-muted-foreground">Unreachable at</span>{" "}
                <span class="break-all font-mono text-foreground">{props.serverUrl()}</span>
                <Show when={props.healthOfflineDetail()}>
                  <span class="mt-1 block break-all font-mono text-11-regular text-muted-foreground">
                    {props.healthOfflineDetail()}
                  </span>
                </Show>
                <span class="mt-1 block text-subtle-foreground">
                  Check that the Ellmgate gateway is running and that this browser can reach it.
                </span>
              </span>
            </Show>
          </div>
          <div class="flex shrink-0 items-center justify-center gap-2 sm:justify-end">
            <Show when={props.health().state === "offline"}>
              <button
                type="button"
                class="rounded-lg border border-border bg-card px-2.5 py-1.5 type-label-sm text-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)]"
                onClick={() => props.retryHealth()}
              >
                Retry connection
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}
