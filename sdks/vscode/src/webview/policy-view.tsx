import { plainRefusalText } from "@ellmgate-ai/sdk/refusal-text"
import type { PolicyChoice } from "../panel/protocol"
import { ChevronDownIcon, CircleAlertIcon, ShieldAlertIcon } from "./icons"
import type { BackgroundProcessView, PolicyHoldView } from "./store"
import type { TurnPolicyStop } from "./transcript-map"
import {
  BACKGROUND_STOP,
  BACKGROUND_STOP_CANCEL,
  BACKGROUND_STOP_CONFIRM,
  BACKGROUND_TITLE,
  ELEVATED_TITLE,
  HOLD_CHOICES_LABEL,
  HOLD_CONTINUE,
  HOLD_RETRY,
  HOLD_TITLE,
  UPDATE_REQUIRED_TEXT,
  UPDATE_REQUIRED_TITLE,
  blockNoticeText,
  elevatedText,
  holdText,
  startedText,
  stopQuestion,
  type ExecutionStatus,
} from "./policy-text"

export type PolicyChoiceOffer = { readonly retry: boolean; readonly onChoose: (choice: PolicyChoice) => void }

function PolicyChoices(props: { offer: PolicyChoiceOffer; held: boolean; pending: boolean }) {
  return (
    <div class="eg-policy-card-actions" role="group" aria-label={HOLD_CHOICES_LABEL}>
      {props.offer.retry ? (
        <button
          type="button"
          class="eg-btn eg-btn--ghost"
          data-action="policy-retry"
          disabled={props.pending}
          onClick={() => props.offer.onChoose("retry")}
        >
          {HOLD_RETRY}
        </button>
      ) : null}
      <button
        type="button"
        class={props.held ? "eg-btn eg-btn--primary" : "eg-btn eg-btn--quiet"}
        data-action="policy-continue"
        disabled={props.pending}
        onClick={() => props.offer.onChoose("continue")}
      >
        {HOLD_CONTINUE}
      </button>
    </div>
  )
}

export function PolicyBlockNotice(props: { stop: TurnPolicyStop; offer?: PolicyChoiceOffer }) {
  const offer = props.stop.reason === "policy_blocked" ? props.offer : undefined
  return (
    <div class="eg-policy-notice" data-tone="info">
      <div class="eg-policy-notice-row">
        <span class="eg-tone-badge">
          <ShieldAlertIcon size={14} />
        </span>
        <span class="eg-policy-notice-text" role="status">
          {blockNoticeText(props.stop)}
        </span>
      </div>
      {offer ? <PolicyChoices offer={offer} held={false} pending={false} /> : null}
    </div>
  )
}

export function PolicyHoldCard(props: {
  hold: PolicyHoldView
  retry: boolean
  onChoose: (choice: PolicyChoice) => void
}) {
  return (
    <div class="eg-policy-card" data-tone="warning" role="alert">
      <div class="eg-policy-card-head">
        <span class="eg-tone-badge">
          <ShieldAlertIcon size={15} />
        </span>
        <div class="eg-policy-card-copy">
          <strong class="eg-policy-card-title">{HOLD_TITLE}</strong>
          <span class="eg-policy-card-text">{holdText(props.hold.action)}</span>
        </div>
      </div>
      <PolicyChoices
        offer={{ retry: props.retry, onChoose: props.onChoose }}
        held={true}
        pending={props.hold.pending}
      />
    </div>
  )
}

export function ElevatedBanner(props: { execution: ExecutionStatus | undefined }) {
  const execution = props.execution
  if (!execution?.elevated) return null
  return (
    <div
      class="eg-callout eg-elevated"
      data-tone={execution.effective === "refuse" ? "warning" : "info"}
      data-effective={execution.effective}
      role="status"
    >
      <span class="eg-tone-badge">
        <ShieldAlertIcon size={15} />
      </span>
      <span class="eg-elevated-copy">
        <strong class="eg-elevated-title">{ELEVATED_TITLE}</strong>
        <span class="eg-elevated-text">{elevatedText(execution.effective)}</span>
      </span>
    </div>
  )
}

export function UpdateRequiredCard() {
  return (
    <div class="eg-policy-card" data-tone="warning" role="alert" data-state="update-required">
      <div class="eg-policy-card-head">
        <span class="eg-tone-badge">
          <CircleAlertIcon size={15} />
        </span>
        <div class="eg-policy-card-copy">
          <strong class="eg-policy-card-title">{UPDATE_REQUIRED_TITLE}</strong>
          <span class="eg-policy-card-text">{UPDATE_REQUIRED_TEXT}</span>
        </div>
      </div>
    </div>
  )
}

const label = (process: BackgroundProcessView) => plainRefusalText(process.description) ?? ""

function ProcessRow(props: {
  process: BackgroundProcessView
  confirming: boolean
  onAskStop: (processId: string) => void
  onCancel: () => void
  onConfirm: (processId: string) => void
}) {
  const { process } = props
  return (
    <li class="eg-bg-item" data-confirming={props.confirming ? "true" : undefined}>
      <div class="eg-bg-copy">
        <span class="eg-bg-description">{props.confirming ? stopQuestion(label(process)) : label(process)}</span>
        {props.confirming ? null : <span class="eg-bg-started">{startedText(process.startedAt)}</span>}
      </div>
      {props.confirming ? (
        <span class="eg-bg-actions">
          <button type="button" class="eg-btn eg-btn--ghost" data-action="background-cancel" onClick={props.onCancel}>
            {BACKGROUND_STOP_CANCEL}
          </button>
          <button
            type="button"
            class="eg-btn eg-btn--danger"
            data-action="background-confirm"
            onClick={() => props.onConfirm(process.id)}
          >
            {BACKGROUND_STOP_CONFIRM}
          </button>
        </span>
      ) : (
        <button
          type="button"
          class="eg-btn eg-btn--ghost"
          data-action="background-stop"
          onClick={() => props.onAskStop(process.id)}
        >
          {BACKGROUND_STOP}
        </button>
      )}
    </li>
  )
}

export function BackgroundProcessList(props: {
  processes: readonly BackgroundProcessView[]
  open: boolean
  confirming?: string
  onToggle: () => void
  onAskStop: (processId: string) => void
  onCancel: () => void
  onConfirm: (processId: string) => void
}) {
  if (props.processes.length === 0) return null
  return (
    <section class="eg-bg" aria-label={BACKGROUND_TITLE}>
      <button type="button" class="eg-bg-toggle" aria-expanded={props.open} onClick={props.onToggle}>
        <span class="eg-bg-title">{BACKGROUND_TITLE}</span>
        <span class="eg-bg-count">{props.processes.length}</span>
        <span class="eg-bg-chevron" data-open={props.open ? "true" : undefined}>
          <ChevronDownIcon size={13} />
        </span>
      </button>
      {props.open ? (
        <ul class="eg-bg-list">
          {props.processes.map((process) => (
            <ProcessRow
              key={process.id}
              process={process}
              confirming={props.confirming === process.id}
              onAskStop={props.onAskStop}
              onCancel={props.onCancel}
              onConfirm={props.onConfirm}
            />
          ))}
        </ul>
      ) : null}
    </section>
  )
}
