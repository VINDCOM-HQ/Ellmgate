import type { QuestionItem, QuestionPrompt as QuestionPromptRequest } from "@ellmgate-ai/sdk"
import { createMemo, createSignal, For, Show } from "solid-js"
import { useSessionData } from "../../providers/session-data"
import { useKitStrings } from "../../providers/kit-strings"
import { Button } from "../controls/button"
import { Icon } from "../display/icon"
import {
  type AnswerSheet,
  answerAt,
  choose,
  commitDraft,
  draft,
  emptySheet,
  finalAnswers,
  goTo,
  toggle,
} from "./question-answers"

function QuestionTabs(props: {
  questions: QuestionItem[]
  sheet: AnswerSheet
  reviewing: boolean
  onSelect: (step: number) => void
}) {
  const i18n = useKitStrings()
  return (
    <div data-slot="ask-tabs">
      <For each={props.questions}>
        {(question, index) => (
          <button
            type="button"
            data-slot="ask-tab"
            data-active={index() === props.sheet.step}
            data-answered={answerAt(props.sheet, index()).length > 0}
            onClick={() => props.onSelect(index())}
          >
            {question.heading}
          </button>
        )}
      </For>
      <button
        type="button"
        data-slot="ask-tab"
        data-active={props.reviewing}
        onClick={() => props.onSelect(props.questions.length)}
      >
        {i18n.t("kit.button.confirm")}
      </button>
    </div>
  )
}

function Review(props: { questions: QuestionItem[]; sheet: AnswerSheet }) {
  const i18n = useKitStrings()
  return (
    <div data-slot="ask-review">
      <div data-slot="ask-review-title">{i18n.t("kit.question.review")}</div>
      <For each={props.questions}>
        {(question, index) => {
          const value = () => answerAt(props.sheet, index()).join(", ")
          return (
            <div data-slot="ask-review-row">
              <span data-slot="ask-review-label">{question.text}</span>
              <span data-slot="ask-review-value" data-answered={Boolean(value())}>
                {value() || i18n.t("kit.question.open")}
              </span>
            </div>
          )
        }}
      </For>
    </div>
  )
}

export function QuestionPrompt(props: { request: QuestionPromptRequest }) {
  const data = useSessionData()
  const i18n = useKitStrings()
  const [sheet, setSheet] = createSignal<AnswerSheet>(emptySheet)
  const questions = () => props.request.items
  const oneShot = createMemo(() => questions().length === 1 && questions()[0]?.allowMultiple !== true)
  const reviewing = () => !oneShot() && sheet().step === questions().length
  const current = () => questions()[sheet().step]
  const multiple = () => current()?.allowMultiple === true
  const picked = () => answerAt(sheet(), sheet().step)
  const draftText = () => sheet().drafts[sheet().step] ?? ""
  const draftPicked = () => Boolean(draftText()) && picked().includes(draftText())

  const reply = (answers: string[][]) => data.replyToQuestion?.({ questionId: props.request.id, answers })
  const settle = (next: AnswerSheet) => {
    if (oneShot() && next.answers[0]?.length) {
      reply([[...next.answers[0]]])
      return
    }
    setSheet(next)
  }
  const pickOption = (label: string) => {
    if (multiple()) setSheet((value) => toggle(value, label))
    else settle(choose(sheet(), label))
  }
  const submitDraft = (event: SubmitEvent) => {
    event.preventDefault()
    const next = commitDraft(sheet(), multiple())
    if (multiple()) setSheet(next)
    else settle(next)
  }

  return (
    <div data-component="ask">
      <Show when={!oneShot()}>
        <QuestionTabs
          questions={questions()}
          sheet={sheet()}
          reviewing={reviewing()}
          onSelect={(step) => setSheet((value) => goTo(value, step))}
        />
      </Show>

      <Show when={!reviewing()}>
        <div data-slot="ask-body">
          <div data-slot="ask-text">
            {current()?.text}
            {multiple() ? ` ${i18n.t("kit.question.multi")}` : ""}
          </div>
          <div data-slot="ask-choices">
            <For each={current()?.choices ?? []}>
              {(option) => {
                const chosen = () => picked().includes(option.label)
                return (
                  <button
                    type="button"
                    data-slot="ask-choice"
                    data-picked={chosen()}
                    onClick={() => pickOption(option.label)}
                  >
                    <span data-slot="ask-choice-label">{option.label}</span>
                    <Show when={option.description}>
                      <span data-slot="ask-choice-hint">{option.description}</span>
                    </Show>
                    <Show when={chosen()}>
                      <Icon name="check-small" size="md" />
                    </Show>
                  </button>
                )
              }}
            </For>
            <button
              type="button"
              data-slot="ask-choice"
              data-picked={draftPicked()}
              onClick={() => setSheet((value) => ({ ...value, editing: true }))}
            >
              <span data-slot="ask-choice-label">{i18n.t("kit.question.custom")}</span>
              <Show when={!sheet().editing && draftText()}>
                <span data-slot="ask-choice-hint">{draftText()}</span>
              </Show>
              <Show when={draftPicked()}>
                <Icon name="check-small" size="md" />
              </Show>
            </button>
            <Show when={sheet().editing}>
              <form data-slot="ask-own-answer-form" onSubmit={submitDraft}>
                <input
                  ref={(element) => queueMicrotask(() => element.focus())}
                  type="text"
                  data-slot="ask-own-answer"
                  placeholder={i18n.t("kit.question.customHint")}
                  value={draftText()}
                  onInput={(event) => setSheet((value) => draft(value, event.currentTarget.value))}
                />
                <Button type="submit" look="filled" size="sm">
                  {i18n.t(multiple() ? "kit.button.add" : "kit.button.send")}
                </Button>
                <Button
                  type="button"
                  look="quiet"
                  size="sm"
                  onClick={() => setSheet((value) => ({ ...value, editing: false }))}
                >
                  {i18n.t("kit.button.cancel")}
                </Button>
              </form>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={reviewing()}>
        <Review questions={questions()} sheet={sheet()} />
      </Show>

      <div data-slot="ask-actions">
        <Button look="quiet" size="sm" onClick={() => data.rejectQuestion?.({ questionId: props.request.id })}>
          {i18n.t("kit.button.dismiss")}
        </Button>
        <Show when={reviewing()}>
          <Button
            look="filled"
            size="sm"
            onClick={() => reply(finalAnswers(sheet(), questions().length).map((answer) => [...answer]))}
          >
            {i18n.t("kit.button.send")}
          </Button>
        </Show>
        <Show when={!oneShot() && !reviewing() && multiple()}>
          <Button
            look="outlined"
            size="sm"
            disabled={picked().length === 0}
            onClick={() => setSheet((value) => goTo(value, value.step + 1))}
          >
            {i18n.t("kit.button.next")}
          </Button>
        </Show>
      </div>
    </div>
  )
}
