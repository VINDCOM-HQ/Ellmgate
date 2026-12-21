import { createMemo, For, Show, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import type { QuestionItem, QuestionPrompt } from "@ellmgate-ai/sdk"
import { useLocale } from "@/context/locale/locale"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { refusalCode } from "@/context/policy/refusal-code"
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
    <Icon name="check-small" size="md" aria-hidden="true" />
  </Show>
)

export function AskPanel(props: { request: QuestionPrompt }) {
  const dirClient = useDirectoryClient()
  const chats = useConversations()
  const { t } = useLocale()

  const [dock, setDock] = createStore({
    tab: 0,
    sheet: [] as QuestionAnswer[],
    drafts: [] as string[],
    editing: false,
    sending: false,
    failed: false,
  })

  let stepTitle: HTMLDivElement | undefined
  let customButton: HTMLButtonElement | undefined

  const questions = () => props.request.items
  const singleShot = createMemo(() => isSingleShot(questions()))
  const reviewing = createMemo(() => !singleShot() && dock.tab === questions().length)
  const current = createMemo<QuestionItem | undefined>(() => questions()[dock.tab])
  const choices = createMemo(() => current()?.choices ?? [])
  const multiple = createMemo(() => current()?.allowMultiple === true)
  const custom = createMemo(() => current()?.allowCustom !== false)
  const draft = createMemo(() => dock.drafts[dock.tab] ?? "")
  const picked = (label: string) => choicesAt(dock.sheet, dock.tab).includes(label)
  const written = createMemo(() =>
    choicesAt(dock.sheet, dock.tab).filter((answer) => !choices().some(({ label }) => label === answer)),
  )

  const settle = async (request: () => Promise<unknown>) => {
    if (dock.sending) return
    const { id, sessionId } = props.request
    const set = chats.set
    const clear = () => set("question", sessionId, (list) => list?.filter((entry) => entry.id !== id) ?? [])
    setDock({ sending: true, failed: false })
    try {
      await request()
      clear()
    } catch (error) {
      if (refusalCode(error) === "question_not_pending") clear()
      else setDock("failed", true)
    } finally {
      setDock("sending", false)
    }
  }

  const answer = (answers: QuestionAnswer[]) =>
    void settle(() => dirClient.client.answerQuestion({ questionId: props.request.id, questionResponse: { answers } }))

  const dismiss = () => void settle(() => dirClient.client.dismissQuestion({ questionId: props.request.id }))

  const goTo = (index: number) => {
    setDock({ tab: index, editing: false })
    queueMicrotask(() => {
      if (stepTitle?.isConnected) stepTitle.focus()
    })
  }

  const commitSingle = (label: string) => {
    setDock("sheet", chooseOnly(dock.sheet, dock.tab, label))
    if (singleShot()) answer([[label]])
    else goTo(dock.tab + 1)
  }

  const chooseOption = (label: string) => {
    if (multiple()) setDock("sheet", toggleChoice(dock.sheet, dock.tab, label))
    else commitSingle(label)
  }

  const startDraft = () => {
    if (!multiple() && written()[0]) setDock("drafts", replaceAt(dock.drafts, dock.tab, written()[0]!))
    setDock("editing", true)
  }

  const focusCustom = () => queueMicrotask(() => {
    if (customButton?.isConnected) customButton.focus()
  })

  const closeDraft = () => {
    setDock("editing", false)
    focusCustom()
  }

  const submitDraft = (event: Event) => {
    event.preventDefault()
    const value = draft().trim()
    if (dock.sending || !custom() || !value) return
    if (multiple()) {
      setDock("sheet", addChoice(dock.sheet, dock.tab, value))
      setDock("drafts", replaceAt(dock.drafts, dock.tab, ""))
      closeDraft()
    } else {
      setDock("drafts", replaceAt(dock.drafts, dock.tab, value))
      commitSingle(value)
      if (singleShot()) closeDraft()
    }
  }

  return (
    <section data-component="ask" aria-label={t("kit.tool.name.questions")} aria-busy={dock.sending}>
      <Show when={!singleShot()}>
        <div data-slot="ask-tabs" role="group" aria-label={t("kit.tool.name.questions")}>
          <For each={questions()}>
            {(question, index) => (
              <button
                type="button"
                data-slot="ask-tab"
                data-active={index() === dock.tab}
                data-answered={choicesAt(dock.sheet, index()).length > 0}
                aria-current={index() === dock.tab ? "step" : undefined}
                disabled={dock.sending}
                onClick={() => goTo(index())}
              >
                {question.heading || question.text}
              </button>
            )}
          </For>
          <button
            type="button"
            data-slot="ask-tab"
            data-active={reviewing()}
            aria-current={reviewing() ? "step" : undefined}
            disabled={dock.sending}
            onClick={() => goTo(questions().length)}
          >
            {t("kit.question.review")}
          </button>
        </div>
      </Show>

      <Show when={!reviewing()}>
        <div data-slot="ask-body">
          <div data-slot="ask-text" ref={stepTitle} tabIndex={-1}>
            {current()?.text}
            <Show when={multiple()}>
              <span data-slot="ask-multiple">{t("kit.question.multi")}</span>
            </Show>
          </div>
          <div data-slot="ask-choices" role="group" aria-label={current()?.text}>
            <For each={choices()}>
              {(option) => (
                <button
                  type="button"
                  data-slot="ask-choice"
                  data-picked={picked(option.label)}
                  aria-pressed={picked(option.label)}
                  disabled={dock.sending}
                  onClick={() => chooseOption(option.label)}
                >
                  <span data-slot="ask-choice-copy">
                    <span data-slot="ask-choice-label">{option.label}</span>
                    <Show when={option.description}>
                      <span data-slot="ask-choice-hint">{option.description}</span>
                    </Show>
                  </span>
                  <PickedMark when={picked(option.label)} />
                </button>
              )}
            </For>
            <Show when={custom()}>
              <Show when={multiple()}>
                <For each={written()}>
                  {(value) => (
                    <button
                      type="button"
                      data-slot="ask-choice"
                      data-picked="true"
                      aria-pressed="true"
                      disabled={dock.sending}
                      onClick={() => {
                        chooseOption(value)
                        focusCustom()
                      }}
                    >
                      <span data-slot="ask-choice-copy">{value}</span>
                      <PickedMark when={true} />
                    </button>
                  )}
                </For>
              </Show>
              <Show when={!dock.editing}>
                <button
                  type="button"
                  data-slot="ask-choice"
                  data-picked={!multiple() && written().length > 0}
                  disabled={dock.sending}
                  ref={customButton}
                  onClick={startDraft}
                >
                  <span data-slot="ask-choice-copy">
                    <span data-slot="ask-choice-label">{t("kit.question.custom")}</span>
                    <Show when={!multiple() && written()[0]}>
                      <span data-slot="ask-choice-hint">{written()[0]}</span>
                    </Show>
                  </span>
                  <PickedMark when={!multiple() && written().length > 0} />
                </button>
              </Show>
              <Show when={dock.editing}>
                <form data-slot="ask-own-answer-form" onSubmit={submitDraft}>
                  <input
                    ref={(field) => queueMicrotask(() => field.isConnected && field.focus())}
                    type="text"
                    data-slot="ask-own-answer"
                    aria-label={t("kit.question.custom")}
                    placeholder={t("kit.question.customHint")}
                    value={draft()}
                    disabled={dock.sending}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape" || event.isComposing) return
                      event.preventDefault()
                      event.stopPropagation()
                      closeDraft()
                    }}
                    onInput={(event) => setDock("drafts", replaceAt(dock.drafts, dock.tab, event.currentTarget.value))}
                  />
                  <Button type="submit" look="filled" size="sm" disabled={dock.sending || !draft().trim()}>
                    {t(multiple() ? "kit.button.add" : "kit.button.send")}
                  </Button>
                  <Button type="button" look="quiet" size="sm" disabled={dock.sending} onClick={closeDraft}>
                    {t("kit.button.cancel")}
                  </Button>
                </form>
              </Show>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={reviewing()}>
        <div data-slot="ask-review">
          <div data-slot="ask-review-title" ref={stepTitle} tabIndex={-1}>{t("kit.question.review")}</div>
          <For each={questions()}>
            {(question, index) => {
              const summary = () => summarizeChoices(dock.sheet, index())
              return (
                <button
                  type="button"
                  data-slot="ask-review-row"
                  disabled={dock.sending}
                  onClick={() => goTo(index())}
                >
                  <span data-slot="ask-choice-copy">
                    <span data-slot="ask-review-label">{question.text}</span>
                    <span data-slot="ask-review-value" data-answered={!!summary()}>
                      {summary() || t("kit.question.open")}
                    </span>
                  </span>
                  <Icon name="chevron-right" size="sm" aria-hidden="true" />
                </button>
              )
            }}
          </For>
        </div>
      </Show>

      <Show when={dock.failed}>
        <p data-slot="ask-error" role="alert">{t("shared.state.requestFailed")}</p>
      </Show>

      <div data-slot="ask-actions">
        <Button type="button" look="quiet" size="sm" onClick={dismiss} disabled={dock.sending}>
          {t("kit.button.dismiss")}
        </Button>
        <Show when={reviewing()}>
          <Button
            type="button"
            look="filled"
            size="sm"
            onClick={() => answer(completeSheet(questions().length, dock.sheet))}
            disabled={dock.sending}
          >
            {t("kit.button.send")}
          </Button>
        </Show>
        <Show when={!reviewing() && multiple()}>
          <Button
            type="button"
            look="outlined"
            size="sm"
            onClick={() => goTo(dock.tab + 1)}
            disabled={dock.sending || choicesAt(dock.sheet, dock.tab).length === 0}
          >
            {t("kit.button.next")}
          </Button>
        </Show>
      </div>
    </section>
  )
}
