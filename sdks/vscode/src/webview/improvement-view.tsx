import { attemptText } from "../panel/harness-labels"
import type { HarnessLesson } from "../panel/harness-types"
import type { ImprovementProgress } from "./harness-store"
import { costText, phaseText, probeStatusText, statusTone } from "./harness-text"
import { XIcon } from "./icons"

type ProbeStatus = ImprovementProgress["probes"][number]["status"]

const WARNING_SHARE = 0.8

function probeTone(status: ProbeStatus) {
  return status === "waiting" ? "neutral" : statusTone(status)
}

function SpendMeter(props: { cost: number; ceiling: number }) {
  const share = props.ceiling > 0 ? Math.min(props.cost / props.ceiling, 1) : 0
  const tone = share >= 1 ? "error" : share >= WARNING_SHARE ? "warning" : "primary"
  const text = `${costText(props.cost)} of ${costText(props.ceiling)}`
  return (
    <div class="eg-spend">
      <span class="eg-work-meta">Spend {text}</span>
      <div class="eg-spend-track" role="meter" aria-label="Improvement spend" aria-valuemin={0}
        aria-valuemax={props.ceiling} aria-valuenow={props.cost} aria-valuetext={text}>
        <span class="eg-spend-fill" data-tone={tone} style={{ inlineSize: `${Math.round(share * 100)}%` }} />
      </div>
    </div>
  )
}

function PendingLesson(props: {
  lesson: HarnessLesson
  phase?: "pending" | "retry"
  disabled: boolean
  onDecide: (decision: "keep" | "discard") => void
}) {
  const busy = props.phase === "pending" || props.disabled
  return (
    <div class="eg-lesson-offer" role="group" aria-label="Suggested lesson">
      <p class="eg-lesson-offer-title">Suggested lesson</p>
      <p class="eg-lesson-note">{props.lesson.note}</p>
      <p class="eg-work-meta">Kept lessons guide the {props.lesson.persona} agent in this workspace.</p>
      {props.phase === "retry" ? <p class="eg-question-feedback" role="status">Could not save your choice. Try again.</p> : null}
      <div class="eg-lesson-actions">
        <button type="button" class="eg-btn eg-btn--quiet" disabled={busy} onClick={() => props.onDecide("discard")}>
          Discard
        </button>
        <button type="button" class="eg-btn eg-btn--primary" disabled={busy} onClick={() => props.onDecide("keep")}>
          {props.phase === "pending" ? "Saving…" : "Keep lesson"}
        </button>
      </div>
    </div>
  )
}

export function ImprovementCard(props: {
  loop: ImprovementProgress
  decision?: { id: string; phase: "pending" | "retry" }
  disabled: boolean
  onDecide: (lessonId: string, decision: "keep" | "discard") => void
  onDismiss: () => void
}) {
  const { loop } = props
  const lesson = loop.pendingLesson
  const finished = loop.phase === "finished"
  const phase = props.decision?.id === lesson?.id ? props.decision?.phase : undefined
  return (
    <section class="eg-work-card eg-improvement" aria-label="Improvement loop" data-phase={loop.phase}>
      <header class="eg-question-header">
        <h2>Improving the answer</h2>
        <span class="eg-work-meta" role="status">{phaseText(loop.phase)}</span>
        {finished && !lesson ? (
          <button type="button" class="eg-icon-btn" title="Close" aria-label="Close" onClick={props.onDismiss}>
            <XIcon size={14} />
          </button>
        ) : null}
      </header>
      <SpendMeter cost={loop.costUsd} ceiling={loop.ceilingUsd} />
      {loop.probes.length > 0 ? (
        <ol class="eg-probe-list">
          {loop.probes.map((probe) => (
            <li key={probe.sessionId}>
              <span>{attemptText(probe.index)}</span>
              <span class={`eg-chip eg-chip--${probeTone(probe.status)}`}>{probeStatusText(probe.status)}</span>
              <span class="eg-work-meta">{costText(probe.costUsd)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {lesson ? (
        <PendingLesson lesson={lesson} phase={phase} disabled={props.disabled}
          onDecide={(decision) => props.onDecide(lesson.id, decision)} />
      ) : null}
    </section>
  )
}
