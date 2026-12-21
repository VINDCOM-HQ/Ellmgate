import { useId, useRef, useState } from "preact/hooks"
import type { PendingQuestion, SessionPlanItem } from "../panel/protocol"
import { validQuestionAnswers } from "../panel/question-choice"
import { LabelText } from "./label-text"

type Item = PendingQuestion["items"][number]
type Draft = { picks: number[]; custom: boolean; text: string }

const empty: Draft = { picks: [], custom: false, text: "" }

function customActive(item: Item, draft: Draft) {
  return item.allowCustom !== false && (!item.choices.length || draft.custom)
}

function collect(item: Item, draft: Draft): string[] {
  const picks = item.choices.filter((_, index) => draft.picks.includes(index)).map((choice) => choice.label)
  const text = draft.text.trim()
  return customActive(item, draft) && text ? [...new Set([...picks, text])] : picks
}

const statusLabel: Record<SessionPlanItem["status"], string> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
}

export function SessionPlan({ items }: { items: SessionPlanItem[] }) {
  if (items.length === 0) return null
  const complete = items.filter((item) => item.status === "completed").length
  const active = items.find((item) => item.status === "in_progress")
  return (
    <details class="eg-work-card eg-plan">
      <summary>
        <span>To-do list</span>
        <span class="eg-work-meta">{complete} of {items.length} completed</span>
        {active ? <span class="eg-plan-current"><strong>In progress</strong> · {active.content}</span> : null}
      </summary>
      <ol class="eg-plan-items">
        {items.map((item) => (
          <li key={item.id} data-status={item.status}>
            <span>{item.content}</span>
            <span class="eg-plan-status">{statusLabel[item.status]}</span>
          </li>
        ))}
      </ol>
    </details>
  )
}

type QuestionProps = {
  request: PendingQuestion
  askedBy?: string
  labels?: readonly string[]
  pending: boolean
  retry: boolean
  disconnected: boolean
  onReply: (answers?: string[][]) => void
}

function AskerLines({ id, lines }: { id: string; lines: readonly string[] }) {
  if (lines.length === 0) return null
  return (
    <div class="eg-question-askers">
      {lines.map((line, index) => (
        <p key={index} id={`${id}-${index}`} class="eg-question-asked-by"><LabelText text={line} /></p>
      ))}
    </div>
  )
}

export function QuestionCard({ request, askedBy, labels = [], pending, retry, disconnected, onReply }: QuestionProps) {
  const group = useId()
  const asker = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [step, setStep] = useState(0)
  const [drafts, setDrafts] = useState<Draft[]>(() => request.items.map(() => empty))
  const total = request.items.length
  const review = step === total
  const current = request.items[step]
  const draft = drafts[step] ?? empty
  const answers = request.items.map((question, index) => collect(question, drafts[index] ?? empty))
  const finished = validQuestionAnswers(request, answers) &&
    request.items.every((question, index) => !customActive(question, drafts[index] ?? empty) || !!drafts[index]?.text.trim())
  const answered = current && answers[step]?.length > 0 && (!customActive(current, draft) || !!draft.text.trim())
  const canSend = finished && !pending && !disconnected
  const askers = [...(askedBy ? [askedBy] : []), ...labels]
  const described = askers.map((_, index) => `${asker}-${index}`).join(" ")

  const edit = (next: Partial<Draft>) =>
    setDrafts((value) => value.map((item, index) => index === step ? { ...item, ...next } : item))

  const go = (index: number) => {
    setStep(index)
    heading.current?.focus()
  }

  const select = (question: Item, index: number, checked: boolean) => {
    if (!question.allowMultiple) {
      edit({ picks: [index], custom: false })
      return
    }
    edit({ picks: checked ? [...draft.picks, index] : draft.picks.filter((pick) => pick !== index) })
  }

  return (
    <section class="eg-work-card eg-question" aria-labelledby={group} aria-describedby={described || undefined}
      aria-busy={pending}>
      <header class="eg-question-header">
        <h2 id={group} tabIndex={-1} ref={heading}>{review ? "Review answers" : "Questions"}</h2>
        {total > 1 ? <span class="eg-work-meta" role="status">{review ? `${total} questions` : `Question ${step + 1} of ${total}`}</span> : null}
      </header>
      <AskerLines id={asker} lines={askers} />
      <div class="eg-question-body">
        {review ? (
          <ol class="eg-question-review">
            {request.items.map((question, index) => (
              <li key={index}>
                <div>
                  <strong>{question.text}</strong>
                  <ul>{answers[index].map((answer) => <li key={answer}>{answer}</li>)}</ul>
                </div>
                <button type="button" class="eg-btn eg-btn--quiet" aria-label={`Edit answer ${index + 1}`}
                  disabled={pending} onClick={() => go(index)}>Edit</button>
              </li>
            ))}
          </ol>
        ) : current ? (
          <fieldset class="eg-question-options" disabled={pending}>
            <legend>
              {current.heading && current.heading !== current.text ? <span class="eg-question-label">{current.heading}</span> : null}
              <strong>{current.text}</strong>
            </legend>
            {current.allowMultiple && current.choices.length > 0 ? <p class="eg-question-hint">Choose all that apply.</p> : null}
            {current.choices.map((choice, index) => (
              <label class="eg-question-choice" key={index}>
                <input type={current.allowMultiple ? "checkbox" : "radio"} name={group} checked={draft.picks.includes(index)}
                  onChange={(event) => select(current, index, event.currentTarget.checked)} />
                <span><strong>{choice.label}</strong>{choice.description ? <small>{choice.description}</small> : null}</span>
              </label>
            ))}
            {current.allowCustom !== false && current.choices.length > 0 ? (
              <label class="eg-question-choice">
                <input type={current.allowMultiple ? "checkbox" : "radio"} name={group} checked={draft.custom}
                  onChange={(event) => edit({ custom: event.currentTarget.checked, picks: current.allowMultiple ? draft.picks : [] })} />
                <span>Write my own answer</span>
              </label>
            ) : null}
            {customActive(current, draft) ? (
              <label class="eg-question-text">
                <span>Your answer</span>
                <textarea rows={2} value={draft.text} onInput={(event) => edit({ text: event.currentTarget.value })} />
              </label>
            ) : null}
          </fieldset>
        ) : null}
      </div>
      {retry ? <p class="eg-question-feedback" role="status">Could not send your response. Try again.</p> : null}
      {disconnected ? <p class="eg-question-hint" role="status">Waiting for the engine to reconnect.</p> : null}
      <footer class="eg-question-actions">
        <button type="button" class="eg-btn eg-btn--quiet" disabled={pending || disconnected} onClick={() => onReply()}>
          Dismiss
        </button>
        <div>
          {step > 0 ? <button type="button" class="eg-btn eg-btn--ghost" disabled={pending} onClick={() => go(step - 1)}>Back</button> : null}
          {review || total === 1 ? (
            <button type="button" class="eg-btn eg-btn--primary" disabled={!canSend} onClick={() => onReply(answers)}>
              {pending ? "Sending…" : retry ? "Retry" : total === 1 ? "Send answer" : "Send answers"}
            </button>
          ) : (
            <button type="button" class="eg-btn eg-btn--primary" disabled={!answered || pending} onClick={() => go(step + 1)}>
              {step === total - 1 ? "Review answers" : "Next"}
            </button>
          )}
        </div>
      </footer>
    </section>
  )
}
