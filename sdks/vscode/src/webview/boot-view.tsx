import type { BootAction, BootProblem, BootStage } from "../panel/protocol"
import { logoMark } from "./logo"
import { CircleAlertIcon, RefreshIcon } from "./icons"
import { bootActionLabel, bootStageText } from "./boot-text"

export function BootLoading(props: { stage: BootStage }) {
  return (
    <div class="eg-boot" role="status" aria-live="polite">
      <img class="eg-start-logo" src={logoMark} alt="" draggable={false} />
      <h1 class="eg-start-title">Starting Ellmgate</h1>
      <p class="eg-start-hint">{bootStageText(props.stage)}</p>
      <div class="eg-typing" aria-hidden="true">
        <span></span>
        <span></span>
        <span></span>
      </div>
    </div>
  )
}

function ActionButton(props: { action: BootAction; primary: boolean; onAction: (action: BootAction) => void }) {
  const look = props.primary ? "eg-btn eg-btn--primary" : "eg-btn eg-btn--ghost"
  return (
    <button type="button" class={look} onClick={() => props.onAction(props.action)}>
      {props.action === "retry" ? <RefreshIcon size={14} /> : null}
      {bootActionLabel(props.action)}
    </button>
  )
}

export function BootProblemCard(props: { problem: BootProblem; onAction: (action: BootAction) => void }) {
  const { problem } = props
  return (
    <div class="eg-failure-wrap eg-view-enter">
      <section class="eg-failure eg-boot-problem" aria-labelledby="eg-boot-title">
        <span class="eg-tone-badge eg-tone-badge--lg" data-tone="error">
          <CircleAlertIcon size={18} />
        </span>
        <div role="alert">
          <h2 class="eg-failure-title" id="eg-boot-title">
            {problem.title}
          </h2>
          {problem.lines.map((line) => (
            <p class="eg-failure-text" key={line}>
              {line}
            </p>
          ))}
        </div>
        {problem.detail ? <pre class="eg-boot-detail">{problem.detail}</pre> : null}
        <div class="eg-failure-actions">
          {problem.actions.map((action, index) => (
            <ActionButton key={action} action={action} primary={index === 0} onAction={props.onAction} />
          ))}
        </div>
      </section>
    </div>
  )
}
