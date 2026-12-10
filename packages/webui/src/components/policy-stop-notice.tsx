import { Button } from "@ellmgate-ai/ui/controls/button"
import { Show, createUniqueId } from "solid-js"
import {
  POLICY_CONTINUE_LABEL,
  POLICY_RETRY_LABEL,
  type PolicyChoice,
  type PolicyStopView,
} from "@/utils/policy-turn-notice"

export const POLICY_CHOICES_LABEL = "How to go on"

const STOPPED_CARD = "flex flex-col gap-2 rounded-md border border-info bg-info-soft px-3 py-2"
const HELD_CARD = "flex flex-col gap-2 rounded-md border border-warning bg-warning-soft px-3 py-2"

export function PolicyStopNotice(props: {
  view: PolicyStopView
  busy: boolean
  onChoose?: (choice: PolicyChoice) => void
}) {
  const textId = createUniqueId()
  const choose = (choice: PolicyChoice) => {
    if (props.busy) return
    props.onChoose?.(choice)
  }
  return (
    <section
      aria-labelledby={textId}
      data-testid="policy-stop-notice"
      data-held={props.view.held ? "" : undefined}
      class={props.view.held ? HELD_CARD : STOPPED_CARD}
    >
      <Show when={props.view.title}>
        {(title) => <h2 class="type-body-sm font-medium text-foreground">{title()}</h2>}
      </Show>
      <p
        id={textId}
        role={props.view.held ? "alert" : "status"}
        class={props.view.held ? "type-body-sm text-muted-foreground" : "type-body-sm text-foreground"}
      >
        {props.view.text}
      </p>
      <Show when={props.view.actions && props.onChoose}>
        <div role="group" aria-label={POLICY_CHOICES_LABEL} class="flex flex-wrap items-center gap-2">
          <Button
            look="outlined"
            size="sm"
            data-testid="policy-stop-retry"
            disabled={props.busy}
            onClick={() => choose("retry")}
          >
            {POLICY_RETRY_LABEL}
          </Button>
          <Button
            look={props.view.held ? "filled" : "quiet"}
            size="sm"
            data-testid="policy-stop-continue"
            disabled={props.busy}
            onClick={() => choose("continue")}
          >
            {POLICY_CONTINUE_LABEL}
          </Button>
        </div>
      </Show>
    </section>
  )
}
