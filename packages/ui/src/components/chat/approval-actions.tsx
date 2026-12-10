import type { ApprovalDecision } from "@ellmgate-ai/sdk"
import { createSignal, Show } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { Button } from "../controls/button"

type Decision = ApprovalDecision["decision"]

export function ApprovalActions(props: {
  onDecide: (response: Decision, message?: string) => void
  disabled?: boolean
  allowAlways?: boolean
  alwaysLabel?: string
  askReason?: boolean
}) {
  const i18n = useKitStrings()
  const [explaining, setExplaining] = createSignal(false)
  const [reason, setReason] = createSignal("")

  const stopExplaining = () => {
    setExplaining(false)
    setReason("")
  }
  const sendRejection = (event: SubmitEvent) => {
    event.preventDefault()
    if (props.disabled) return
    props.onDecide("deny", reason().trim() || undefined)
    stopExplaining()
  }

  return (
    <Show
      when={explaining() && (props.askReason ?? true)}
      fallback={
        <div data-slot="approval-actions">
          <Button look="quiet" size="sm" disabled={props.disabled} onClick={() => props.onDecide("deny")}>
            {i18n.t("kit.permit.deny")}
          </Button>
          <Show when={props.askReason ?? true}>
            <Button look="quiet" size="sm" disabled={props.disabled} onClick={() => setExplaining(true)}>
              {i18n.t("kit.permit.denyWhy")}
            </Button>
          </Show>
          <Show when={props.allowAlways ?? true}>
            <Button look="outlined" size="sm" disabled={props.disabled} onClick={() => props.onDecide("allow_always")}>
              {props.alwaysLabel ?? i18n.t("kit.permit.always")}
            </Button>
          </Show>
          <Button look="filled" size="sm" disabled={props.disabled} onClick={() => props.onDecide("allow_once")}>
            {i18n.t("kit.permit.once")}
          </Button>
        </div>
      }
    >
      <form data-slot="approval-reject-form" onSubmit={sendRejection}>
        <input
          ref={(element) => queueMicrotask(() => element.focus())}
          type="text"
          data-slot="approval-reject-field"
          placeholder={i18n.t("kit.permit.whyHint")}
          value={reason()}
          disabled={props.disabled}
          onInput={(event) => setReason(event.currentTarget.value)}
        />
        <Button type="submit" look="filled" size="sm" disabled={props.disabled}>
          {i18n.t("kit.permit.sendWhy")}
        </Button>
        <Button type="button" look="quiet" size="sm" disabled={props.disabled} onClick={stopExplaining}>
          {i18n.t("kit.button.cancel")}
        </Button>
      </form>
    </Show>
  )
}
