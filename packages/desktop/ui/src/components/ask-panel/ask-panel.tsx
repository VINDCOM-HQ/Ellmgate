import { For, Show, createMemo, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { requestErrorMessage } from "@ellmgate-ai/util/request-error"
import type { QuestionItem, QuestionPrompt } from "@ellmgate-ai/sdk"
import { useLocale } from "@/context/locale/locale"
import { useDirectoryClient } from "@/context/engine/directory-client"
import {
  addChoice,
  choicesAt,
  chooseOnly,
  completeSheet,
  isSingleShot,
  replaceAt,
  summarizeChoices,
  toggleChoice,
} from "./answers"

type QuestionAnswer = string[]

const PickedMark: Component<{ when: boolean }> = (props) => (
  <Show when={props.when}>
    <Icon name="check-small" size="md" />
  </Show>
)

const focusSoon = (el: HTMLInputElement) => void setTimeout(() => el.focus())

export function AskPanel(props: { request: QuestionPrompt }) {
  const dirClient = useDirectoryClient()
  const { t } = useLocale()

  const [dock, setDock] = createStore({
    tab: 0,
    sheet: [] as QuestionAnswer[],
    drafts: [] as string[],
    editing: false,
    sending: false,
  })

  const questions = () => props.request.items
  const singleShot = createMemo(() => isSingleShot(questions()))
  const reviewing = createMemo(() => !singleShot() && dock.tab === questions().length)
  const current = createMemo<QuestionItem | undefined>(() => questions()[dock.tab])
  const choices = createMemo(() => current()?.choices ?? [])
  const multiple = createMemo(() => current()?.allowMultiple === true)
  const draft = createMemo(() => dock.drafts[dock.tab] ?? "")
  const picked = (label: string) => choicesAt(dock.sheet, dock.tab).includes(label)
  const draftPicked = createMemo(() => !!draft() && picked(draft()))

  const send = (request: Promise<unknown>) => {
    setDock("sending", true)
    request
      .catch((error: unknown) =>
        showToast({
          tone: "error",
          title: t("shared.state.requestFailed"),
          description: requestErrorMessage(error, t("errors.unknown")),
        }),
      )
      .finally(() => setDock("sending", false))
  }

  const answer = (answers: QuestionAnswer[]) => {
    if (dock.sending) return
    send(dirClient.client.answerQuestion({ questionId: props.request.id, questionResponse: { answers } }))
  }

  const dismiss = () => {
    if (dock.sending) return
    send(dirClient.client.dismissQuestion({ questionId: props.request.id }))
  }

  const goTo = (index: number) => {
    setDock("tab", index)
    setDock("editing", false)
  }

  const commitSingle = (label: string, fromDraft: boolean) => {
    setDock("sheet", chooseOnly(dock.sheet, dock.tab, label))
    if (fromDraft) setDock("drafts", replaceAt(dock.drafts, dock.tab, label))
    if (singleShot()) {
      answer([[label]])
      return
    }
    setDock("tab", dock.tab + 1)
  }

  const chooseOption = (label: string) => {
    if (dock.sending) return
    if (multiple()) setDock("sheet", toggleChoice(dock.sheet, dock.tab, label))
    else commitSingle(label, false)
  }

  const startDraft = () => {
    if (!dock.sending) setDock("editing", true)
  }

  const submitDraft = (event: Event) => {
    event.preventDefault()
    if (dock.sending) return
    const value = draft().trim()
    if (value && multiple()) setDock("sheet", addChoice(dock.sheet, dock.tab, value))
    if (value && !multiple()) commitSingle(value, true)
    setDock("editing", false)
  }

  return (
    <div data-component="ask">
      <Show when={!singleShot()}>
        <div data-slot="ask-tabs">
          <For each={questions()}>
            {(question, index) => (
              <button
                data-slot="ask-tab"
                data-active={index() === dock.tab}
                data-answered={choicesAt(dock.sheet, index()).length > 0}
                disabled={dock.sending}
                onClick={() => goTo(index())}
              >
                {question.heading}
              </button>
            )}
          </For>
          <button
            data-slot="ask-tab"
            data-active={reviewing()}
            disabled={dock.sending}
            onClick={() => goTo(questions().length)}
          >
            {t("kit.button.confirm")}
          </button>
        </div>
      </Show>

      <Show when={!reviewing()}>
        <div data-slot="ask-body">
          <div data-slot="ask-text">
            {current()?.text}
            {multiple() ? ` ${t("kit.question.multi")}` : ""}
          </div>
          <div data-slot="ask-choices">
            <For each={choices()}>
              {(option) => (
                <button
                  data-slot="ask-choice"
                  data-picked={picked(option.label)}
                  disabled={dock.sending}
                  onClick={() => chooseOption(option.label)}
                >
                  <span data-slot="ask-choice-label">{option.label}</span>
                  <Show when={option.description}>
                    <span data-slot="ask-choice-hint">{option.description}</span>
                  </Show>
                  <PickedMark when={picked(option.label)} />
                </button>
              )}
            </For>
            <button data-slot="ask-choice" data-picked={draftPicked()} disabled={dock.sending} onClick={startDraft}>
              <span data-slot="ask-choice-label">{t("kit.question.custom")}</span>
              <Show when={!dock.editing && draft()}>
                <span data-slot="ask-choice-hint">{draft()}</span>
              </Show>
              <PickedMark when={draftPicked()} />
            </button>
            <Show when={dock.editing}>
              <form data-slot="ask-own-answer-form" onSubmit={submitDraft}>
                <input
                  ref={focusSoon}
                  type="text"
                  data-slot="ask-own-answer"
                  placeholder={t("kit.question.customHint")}
                  value={draft()}
                  disabled={dock.sending}
                  onInput={(event) => setDock("drafts", replaceAt(dock.drafts, dock.tab, event.currentTarget.value))}
                />
                <Button type="submit" look="filled" size="sm" disabled={dock.sending}>
                  {t(multiple() ? "kit.button.add" : "kit.button.send")}
                </Button>
                <Button
                  type="button"
                  look="quiet"
                  size="sm"
                  disabled={dock.sending}
                  onClick={() => setDock("editing", false)}
                >
                  {t("kit.button.cancel")}
                </Button>
              </form>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={reviewing()}>
        <div data-slot="ask-review">
          <div data-slot="ask-review-title">{t("kit.question.review")}</div>
          <For each={questions()}>
            {(question, index) => {
              const summary = () => summarizeChoices(dock.sheet, index())
              return (
                <div data-slot="ask-review-row">
                  <span data-slot="ask-review-label">{question.text}</span>
                  <span data-slot="ask-review-value" data-answered={!!summary()}>
                    {summary() || t("kit.question.open")}
                  </span>
                </div>
              )
            }}
          </For>
        </div>
      </Show>

      <div data-slot="ask-actions">
        <Button look="quiet" size="sm" onClick={dismiss} disabled={dock.sending}>
          {t("kit.button.dismiss")}
        </Button>
        <Show when={!singleShot() && reviewing()}>
          <Button
            look="filled"
            size="sm"
            onClick={() => answer(completeSheet(questions().length, dock.sheet))}
            disabled={dock.sending}
          >
            {t("kit.button.send")}
          </Button>
        </Show>
        <Show when={!singleShot() && !reviewing() && multiple()}>
          <Button
            look="outlined"
            size="sm"
            onClick={() => goTo(dock.tab + 1)}
            disabled={dock.sending || choicesAt(dock.sheet, dock.tab).length === 0}
          >
            {t("kit.button.next")}
          </Button>
        </Show>
      </div>
    </div>
  )
}
