import { createEffect, createSignal, createUniqueId, Show } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import "./turn-thinking.css"

export function TurnThinking(props: {
  text: string
  replying: boolean
  settled?: boolean
  manualOpen?: boolean
  onManualChange?: (open: boolean) => void
}) {
  const strings = useKitStrings()
  const panelId = createUniqueId()
  const [manual, setManual] = createSignal<boolean>()
  const [replyStarted, setReplyStarted] = createSignal(false)
  createEffect(() => {
    if (props.replying || props.settled) setReplyStarted(true)
  })
  const open = () =>
    (props.onManualChange ? props.manualOpen : manual()) ?? !(replyStarted() || props.replying || props.settled)
  function chooseOpen(value: boolean) {
    if (props.onManualChange) props.onManualChange(value)
    else setManual(value)
  }

  return (
    <Show when={props.text.trim()}>
      <div data-component="turn-thinking" aria-live="off">
        <button type="button" aria-expanded={open()} aria-controls={panelId} onClick={() => chooseOpen(!open())}>
          <span aria-hidden="true" data-slot="chevron">›</span>
          {strings.t("kit.progress.thinking")}
        </button>
        <div data-slot="thinking-panel" data-open={open()} id={panelId} aria-hidden={!open()} inert={!open()}>
          <div data-slot="thinking-clip">
            <div data-slot="thinking-text" tabIndex={open() ? 0 : -1} onFocus={() => chooseOpen(true)}>
              {props.text}
            </div>
          </div>
        </div>
      </div>
    </Show>
  )
}
