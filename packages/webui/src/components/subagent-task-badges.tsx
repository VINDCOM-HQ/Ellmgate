import { For, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import { Markdown } from "@ellmgate-ai/ui/files/markdown"

import { LucideBot } from "@/components/lucide-icons"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"
import type { ChatAgentOption } from "@/types/agent-persona"
import { measureSubagentDetailAnchor } from "@/utils/subagent-detail-anchor"
import { subagentRunErrorMessage, subagentRunShowsResponseBody } from "@/utils/subagent-run-error-message"
import type { SubagentRun } from "@/utils/subagent-runs"

type Props = {
  runs: () => SubagentRun[]
  agentOptions: () => ChatAgentOption[]
}

function agentColor(options: ChatAgentOption[], name: string): string | undefined {
  const color = options.find((a) => a.name === name)?.color
  return typeof color === "string" && color.length > 0 ? color : undefined
}

function statusShort(run: SubagentRun): string {
  if (run.status === "running") return "Working"
  if (run.status === "error") return "Failed"
  return "Done"
}

function SubagentDetailPanel(props: { run: SubagentRun; onClose: () => void }) {
  const assistantMessageContentClass = "min-w-0 break-words px-0 py-0.5 type-body text-foreground"
  const failed = () => props.run.status === "error"
  const errorText = () => subagentRunErrorMessage(props.run)
  const showResponseBody = () => subagentRunShowsResponseBody(props.run)

  return (
    <div
      class="webui-subagent-detail webui-chat-theme text-foreground"
      role="dialog"
      aria-modal="true"
      aria-label={`${props.run.subagentType} task`}
      data-testid={`subagent-detail-${props.run.id}`}
      onClick={(e) => e.stopPropagation()}
    >
      <header class="webui-subagent-detail__header">
        <div class="min-w-0">
          <p class="type-label text-foreground">{props.run.subagentType}</p>
          <p class="type-body-sm text-muted-foreground break-words">{props.run.description}</p>
        </div>
        <button
          type="button"
          class="shrink-0 rounded-lg p-1 text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
          aria-label="Close"
          onClick={() => props.onClose()}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div class="webui-subagent-detail__body webui-scroll">
        <Show when={failed()}>
          <div
            class="webui-subagent-detail__error mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-2"
            role="alert"
            data-testid={`subagent-detail-error-${props.run.id}`}
          >
            <p class="text-11-medium uppercase tracking-wide text-red-600 dark:text-red-400">Error</p>
            <p class="mt-1 whitespace-pre-wrap break-words type-body text-red-600 dark:text-red-400">{errorText()}</p>
          </div>
        </Show>
        <Show when={props.run.prompt.trim().length > 0}>
          <div class="mb-3 rounded-lg bg-[color:var(--webui-hover-subtle)] px-2.5 py-2">
            <p class="text-11-medium uppercase tracking-wide text-subtle-foreground">Task</p>
            <p class="mt-1 whitespace-pre-wrap break-words type-body-sm text-foreground">{props.run.prompt}</p>
          </div>
        </Show>
        <Show
          when={showResponseBody()}
          fallback={
            <Show when={!failed()}>
              <div class={assistantMessageContentClass}>
                <Show when={props.run.status === "running"}>
                  <p class="type-body text-muted-foreground">Working…</p>
                </Show>
              </div>
            </Show>
          }
        >
          <div class={assistantMessageContentClass}>
            <Show
              when={props.run.status === "running"}
              fallback={
                <Markdown
                  text={props.run.response}
                  cacheKey={`subagent-detail-${props.run.id}`}
                  class="webui-chat-markdown"
                />
              }
            >
              <p class="whitespace-pre-wrap break-words">{props.run.response}</p>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}

export function SubagentTaskBadges(props: Props) {
  const [selectedId, setSelectedId] = createSignal<string | null>(null)
  const [anchorButton, setAnchorButton] = createSignal<HTMLButtonElement | undefined>(undefined)
  const [anchorPosition, setAnchorPosition] = createSignal({ leftPx: 0, bottomPx: 0 })

  const selectedRun = () => {
    const id = selectedId()
    if (!id) return undefined
    return props.runs().find((run) => run.id === id)
  }

  function refreshAnchorPosition() {
    const button = anchorButton()
    if (!button) return
    setAnchorPosition(measureSubagentDetailAnchor(button))
  }

  function openRun(runId: string, button: HTMLButtonElement) {
    setAnchorButton(button)
    setSelectedId(runId)
    queueMicrotask(refreshAnchorPosition)
  }

  function closeRun() {
    setSelectedId(null)
    setAnchorButton(undefined)
  }

  createEffect(() => {
    const runs = props.runs()
    const id = selectedId()
    if (id && !runs.some((r) => r.id === id)) {
      closeRun()
    }
  })

  createEffect(() => {
    if (!selectedId()) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRun()
    }
    document.addEventListener("keydown", onKey)
    onCleanup(() => document.removeEventListener("keydown", onKey))
  })

  createEffect(() => {
    if (!selectedId()) return
    refreshAnchorPosition()
    const onViewport = () => refreshAnchorPosition()
    window.addEventListener("resize", onViewport)
    window.addEventListener("scroll", onViewport, true)
    onCleanup(() => {
      window.removeEventListener("resize", onViewport)
      window.removeEventListener("scroll", onViewport, true)
    })
  })

  return (
    <>
      <div
        class="webui-subagent-composer-rail"
        classList={{
          "webui-subagent-composer-rail--visible": props.runs().length > 0,
          "webui-subagent-composer-rail--popup-open": !!selectedId(),
        }}
        role="group"
        aria-label="Sub-agent activity"
        aria-hidden={props.runs().length === 0}
        data-testid="subagent-task-badges"
      >
        <For each={props.runs()}>
          {(run) => {
            const accent = () => agentColor(props.agentOptions(), run.subagentType)
            const isOpen = () => selectedId() === run.id
            const tooltip = () => {
              const base = `${run.subagentType} — ${statusShort(run)}`
              if (run.status !== "error") return base
              return `${base}: ${subagentRunErrorMessage(run)}`
            }
            return (
              <div class="webui-chat-composer-context-indicators__cluster webui-chat-composer-context-indicators__subagent-item relative w-max">
                <WebuiMessageActionTooltip label={tooltip()} placement="top">
                  <button
                    type="button"
                    class="webui-chat-composer-context-indicators__subagent-badge"
                    classList={{
                      "webui-chat-composer-context-indicators__subagent-badge--active": isOpen(),
                      "webui-chat-composer-context-indicators__subagent-badge--error": run.status === "error",
                    }}
                    style={accent() ? { "border-left": `2px solid ${accent()}` } : undefined}
                    data-testid={`subagent-badge-${run.id}`}
                    aria-expanded={isOpen()}
                    aria-haspopup="dialog"
                    onClick={(e) => {
                      const button = e.currentTarget
                      if (isOpen()) {
                        closeRun()
                        return
                      }
                      openRun(run.id, button)
                    }}
                  >
                    <LucideBot size={14} class={`shrink-0 text-link${run.status === "running" ? " opacity-80" : ""}`} />
                    <span
                      class="whitespace-nowrap text-11-medium text-link"
                      classList={{
                        "webui-subagent-badge-label--working": run.status === "running",
                      }}
                    >
                      {run.subagentType}
                    </span>
                    <span
                      class="inline-flex w-3 shrink-0 justify-center text-link"
                      classList={{ "text-red-500": run.status === "error" }}
                      aria-hidden={run.status !== "done" && run.status !== "error"}
                    >
                      <Show when={run.status === "done"}>✓</Show>
                      <Show when={run.status === "error"}>×</Show>
                    </span>
                  </button>
                </WebuiMessageActionTooltip>
              </div>
            )
          }}
        </For>
      </div>
      <Show when={selectedRun()}>
        {(run) => (
          <>
            <Portal>
              <div
                class="webui-subagent-detail-anchor webui-subagent-detail-anchor--portaled webui-chat-theme"
                style={{
                  left: `${anchorPosition().leftPx}px`,
                  bottom: `${anchorPosition().bottomPx}px`,
                }}
              >
                <SubagentDetailPanel run={run()} onClose={closeRun} />
              </div>
            </Portal>
            <button
              type="button"
              class="fixed inset-0 z-40 bg-black/20"
              aria-label="Dismiss sub-agent details"
              onClick={closeRun}
            />
          </>
        )}
      </Show>
    </>
  )
}
