import type { Accessor } from "solid-js"
import { SolarCopy, SolarCheckCircle, SolarPen2, SolarRestart, SolarTrashBin2 } from "@/components/solar-linear-icons"
import { WebuiMessageActionTooltip } from "@/components/webui-message-action-tooltip"
import { Show, createSignal } from "solid-js"

type Props = {
  plainText: string
  canResend: Accessor<boolean>
  onResend: () => void | Promise<void>
  onEdit?: () => void
  onDelete?: () => void | Promise<void>
  disabled: boolean
}

export function UserMessageActions(props: Props) {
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

  const btn =
    "flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground disabled:pointer-events-none disabled:opacity-30"

  return (
    <div class="flex min-h-8 items-center justify-end gap-0.5" role="toolbar" aria-label="User message actions">
      <WebuiMessageActionTooltip label="Copy message">
        <button type="button" class={btn} aria-label="Copy message" onClick={() => void copyText()}>
          <Show when={copyDone()} fallback={<SolarCopy class="h-4 w-4" />}>
            <SolarCheckCircle class="h-4 w-4" />
          </Show>
        </button>
      </WebuiMessageActionTooltip>
      <WebuiMessageActionTooltip
        label={
          props.canResend()
            ? "Resend — regenerate the assistant reply for this message"
            : "Resend when the assistant has replied to this message"
        }
      >
        <span class="inline-flex">
          <button
            type="button"
            class={btn}
            aria-label="Resend message"
            disabled={props.disabled || !props.canResend()}
            onClick={() => void Promise.resolve(props.onResend())}
          >
            <SolarRestart class="h-4 w-4" />
          </button>
        </span>
      </WebuiMessageActionTooltip>
      <Show when={props.onEdit}>
        <WebuiMessageActionTooltip label="Edit & resend — change this message and regenerate">
          <span class="inline-flex">
            <button
              type="button"
              class={btn}
              aria-label="Edit message"
              disabled={props.disabled}
              onClick={() => props.onEdit?.()}
            >
              <SolarPen2 class="h-4 w-4" />
            </button>
          </span>
        </WebuiMessageActionTooltip>
      </Show>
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
