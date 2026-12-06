import { z } from "zod"
import { zQuestionRequestedEvent } from "@ellmgate-ai/sdk/engine-zod"

export const QuestionOption = z.object({
  label: z.string().min(1),
  description: z.string().optional().default(""),
})

export const QuestionInfo = z.object({
  question: z.string().min(1),
  header: z.string().optional().default(""),
  options: z.array(QuestionOption).default([]),
  multiple: z.boolean().optional().default(false),
  custom: z.boolean().optional().default(true),
})
export type QuestionInfo = z.infer<typeof QuestionInfo>

export const QuestionRequest = z.object({
  id: z.string().min(1),
  sessionId: z.string().optional(),
  questions: z.array(QuestionInfo).min(1),
})
export type QuestionRequest = z.infer<typeof QuestionRequest>

type WireItem = z.infer<typeof zQuestionRequestedEvent>["question"]["items"][number]

function questionInfoOf(item: WireItem): QuestionInfo {
  return QuestionInfo.parse({
    question: item.text,
    header: item.heading,
    options: item.choices,
    multiple: item.allowMultiple,
    custom: item.allowCustom,
  })
}

export const TYPE_OWN_ANSWER = "Type my own answer"

export interface QuestionPickItem {
  label: string
  description?: string
  custom: boolean
}

export interface QuestionUi {
  pick(
    question: QuestionInfo,
    items: QuestionPickItem[],
    index: number,
    total: number,
  ): Promise<QuestionPickItem[] | undefined>
  type(question: QuestionInfo): Promise<string | undefined>
}

export type QuestionOutcome = { kind: "answered"; answers: string[][] } | { kind: "dismissed" }

export function toQuestionRequest(data: Record<string, unknown>): QuestionRequest | undefined {
  const parsed = zQuestionRequestedEvent.safeParse(data)
  if (!parsed.success) return undefined
  const { id, sessionId, items } = parsed.data.question
  return { id, sessionId, questions: items.map(questionInfoOf) }
}

export function pickItems(question: QuestionInfo): QuestionPickItem[] {
  const options = question.options.map((option) => ({
    label: option.label,
    description: option.description || undefined,
    custom: false,
  }))
  return question.custom ? [...options, { label: TYPE_OWN_ANSWER, custom: true }] : options
}

async function answerOne(
  ui: QuestionUi,
  question: QuestionInfo,
  index: number,
  total: number,
): Promise<string[] | undefined> {
  const picked = await ui.pick(question, pickItems(question), index, total)
  if (!picked || picked.length === 0) return undefined
  const chosen = picked.filter((item) => !item.custom).map((item) => item.label)
  if (!picked.some((item) => item.custom)) return chosen
  const typed = (await ui.type(question))?.trim()
  if (!typed) return chosen.length > 0 ? chosen : undefined
  return [...chosen, typed]
}

export async function askQuestions(ui: QuestionUi, request: QuestionRequest): Promise<QuestionOutcome> {
  const total = request.questions.length
  const answers: string[][] = []
  for (const [index, question] of request.questions.entries()) {
    const answer = await answerOne(ui, question, index, total)
    if (!answer) return { kind: "dismissed" }
    answers.push(answer)
  }
  return { kind: "answered", answers }
}
