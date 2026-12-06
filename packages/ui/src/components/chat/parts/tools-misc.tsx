import type { PlanItem } from "@ellmgate-ai/sdk"
import { createMemo, For, Show } from "solid-js"
import { countLabel, useKitStrings } from "../../../providers/kit-strings"
import { ToolCard } from "../tool-card"
import { Checkbox } from "../../controls/checkbox"
import { Markdown } from "../../files/markdown"
import { defineToolView, type ToolViewProps } from "./renderers"
import { metadataOf } from "../tool-metadata"
import { textField } from "./tool-input"
import { shellTranscript } from "./tool-transcript"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

type QuestionInput = { question: string }

function isTodo(value: unknown): value is Pick<PlanItem, "content" | "status"> {
  return isRecord(value) && typeof value.content === "string" && typeof value.status === "string"
}

function isQuestion(value: unknown): value is QuestionInput {
  return isRecord(value) && typeof value.question === "string"
}

function listOf<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  return Array.isArray(value) ? value.filter(guard) : []
}

function ShellTool(props: ToolViewProps) {
  const i18n = useKitStrings()
  const command = () => textField(props.input, "command") ?? ""
  const output = () => props.output || metadataOf(props.metadata, "shell")?.output || ""
  return (
    <ToolCard
      {...props}
      glyph="console"
      heading={{ label: i18n.t("kit.tool.name.shell"), detail: textField(props.input, "description") }}
    >
      <div data-component="call-output" data-scrollable>
        <Markdown text={shellTranscript(command(), output())} />
      </div>
    </ToolCard>
  )
}

function TodoTool(props: ToolViewProps) {
  const i18n = useKitStrings()
  const todos = createMemo(() => listOf(metadataOf(props.metadata, "todo")?.todos ?? props.input.todos, isTodo))
  const progress = () => {
    const list = todos()
    return list.length === 0 ? "" : `${list.filter((todo) => todo.status === "completed").length}/${list.length}`
  }
  return (
    <ToolCard
      {...props}
      startOpen
      glyph="checklist"
      heading={{ label: i18n.t("kit.tool.name.todos"), detail: progress() }}
    >
      <Show when={todos().length > 0}>
        <div data-component="todo-list">
          <For each={todos()}>
            {(todo) => (
              <Checkbox readOnly checked={todo.status === "completed"}>
                <div data-slot="part-todo-body" data-completed={todo.status === "completed"}>
                  {todo.content}
                </div>
              </Checkbox>
            )}
          </For>
        </div>
      </Show>
    </ToolCard>
  )
}

function QuestionTool(props: ToolViewProps) {
  const i18n = useKitStrings()
  const questions = createMemo(() => listOf(props.input.questions, isQuestion))
  const answers = createMemo(() => metadataOf(props.metadata, "question")?.answers ?? [])
  const answered = () => answers().length > 0
  const summary = () => {
    const count = questions().length
    if (count === 0) return ""
    if (answered()) return i18n.t("kit.question.answered", { count })
    return countLabel(i18n, "question", count)
  }
  return (
    <ToolCard
      {...props}
      startOpen={answered()}
      glyph="bubble-5"
      heading={{ label: i18n.t("kit.tool.name.questions"), detail: summary() }}
    >
      <Show when={answered()}>
        <div data-component="ask-answers">
          <For each={questions()}>
            {(question, index) => (
              <div data-slot="ask-answer">
                <div data-slot="ask-text">{question.question}</div>
                <div data-slot="ask-answer-text">
                  {(answers()[index()] ?? []).join(", ") || i18n.t("kit.question.skipped")}
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </ToolCard>
  )
}

defineToolView("bash", ShellTool)
defineToolView("todowrite", TodoTool)
defineToolView("question", QuestionTool)
