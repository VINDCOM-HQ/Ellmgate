import type { Accessor } from "solid-js"
import { Show, createSignal } from "solid-js"
import {
  SolarCheckCircle,
  SolarCopy,
  SolarRestart,
  SolarSadCircle,
  SolarShare,
  SolarSmileCircle,
  SolarTrashBin2,
} from "@/components/solar-linear-icons"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"

export type AssistantFeedback = "up" | "down" | undefined

type Props = {
  plainText: string
  feedback: Accessor<AssistantFeedback>
  onFeedback: (next: AssistantFeedback) => void
  onTryAgain: () => void | Promise<void>
  onDelete?: () => void | Promise<void>
  disabled: boolean
}

export function AssistantMessageActions(props: Props) {
  const [copyDone, setCopyDone] = createSignal(false)
  const [confirmDelete, setConfirmDelete] = createSignal(false)
  let confirmTimer: ReturnType<typeof setTimeout> | undefined

  function handleDelete() {
    if (!confirmDelete()) {
      setConfirmDelete(true)
      clearTimeout(confirmTimer)
      confirmTimer = setTimeout(() => setConfirmDelete(false), 3000)
      return
    }
    clearTimeout(confirmTimer)
    setConfirmDelete(false)
    void Promise.resolve(props.onDelete?.())
  }

  async function copyText() {
    const text = props.plainText
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopyDone(true)
      setTimeout(() => setCopyDone(false), 2000)
    } catch {}
  }

  async function shareText() {
    const text = props.plainText
    if (!text) return
    try {
      if (typeof navigator !== "undefined" && navigator.share) {
        await navigator.share({ text })
        return
      }
    } catch {}
    try {
      await navigator.clipboard.writeText(text)
      setCopyDone(true)
      setTimeout(() => setCopyDone(false), 2000)
    } catch {}
  }

  function toggleThumb(kind: "up" | "down") {
    if (props.feedback() === kind) {
      props.onFeedback(undefined)
    } else {
      props.onFeedback(kind)
    }
  }

  const btn =
    "flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"

  return (
    <div
      class="flex min-h-8 w-full max-w-full flex-wrap items-center justify-start gap-0.5"
      role="toolbar"
      aria-label="Assistant message actions"
    >
      <WebuiMessageActionTooltip label="Copy response">
        <button type="button" class={btn} aria-label="Copy response" onClick={() => void copyText()}>
          <Show when={copyDone()} fallback={<SolarCopy class="h-4 w-4" />}>
            <SolarCheckCircle class="h-4 w-4" />
          </Show>
        </button>
      </WebuiMessageActionTooltip>
      <WebuiMessageActionTooltip label="Good response">
        <button
          type="button"
          class={btn}
          classList={{
            "text-foreground": props.feedback() === "up",
          }}
          aria-label="Good response"
          aria-pressed={props.feedback() === "up"}
          onClick={() => toggleThumb("up")}
        >
          <SolarSmileCircle class="h-4 w-4" />
        </button>
      </WebuiMessageActionTooltip>
      <WebuiMessageActionTooltip label="Bad response">
        <button
          type="button"
          class={btn}
          classList={{
            "text-foreground": props.feedback() === "down",
          }}
          aria-label="Bad response"
          aria-pressed={props.feedback() === "down"}
          onClick={() => toggleThumb("down")}
        >
          <SolarSadCircle class="h-4 w-4" />
        </button>
      </WebuiMessageActionTooltip>
      <WebuiMessageActionTooltip label="Share response">
        <button type="button" class={btn} aria-label="Share response" onClick={() => void shareText()}>
          <SolarShare class="h-4 w-4" />
        </button>
      </WebuiMessageActionTooltip>
      <WebuiMessageActionTooltip label="Try again">
        <span class="inline-flex">
          <button
            type="button"
            class={btn}
            aria-label="Try again"
            disabled={props.disabled}
            onClick={() => void Promise.resolve(props.onTryAgain())}
          >
            <SolarRestart class="h-4 w-4" />
          </button>
        </span>
      </WebuiMessageActionTooltip>
      <Show when={props.onDelete}>
        <WebuiMessageActionTooltip
          label={confirmDelete() ? "Click again — also deletes the replies below it" : "Delete message + its replies"}
        >
          <span class="inline-flex">
            <button
              type="button"
              class={btn}
              classList={{ "text-red-500 hover:text-red-500": confirmDelete() }}
              aria-label={confirmDelete() ? "Confirm delete message" : "Delete message"}
              disabled={props.disabled}
              onClick={handleDelete}
            >
              <SolarTrashBin2 class="h-4 w-4" />
            </button>
          </span>
        </WebuiMessageActionTooltip>
      </Show>
    </div>
  )
}
