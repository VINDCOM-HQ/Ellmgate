type QuestionAnswer = readonly string[]

export type AnswerSheet = {
  readonly step: number
  readonly answers: readonly QuestionAnswer[]
  readonly drafts: readonly string[]
  readonly editing: boolean
}

export const emptySheet: AnswerSheet = { step: 0, answers: [], drafts: [], editing: false }

function replaceAt<T>(list: readonly T[], index: number, value: T): T[] {
  const next = [...list]
  next[index] = value
  return next
}

export function answerAt(sheet: AnswerSheet, index: number): QuestionAnswer {
  return sheet.answers[index] ?? []
}

export function goTo(sheet: AnswerSheet, step: number): AnswerSheet {
  return { ...sheet, step, editing: false }
}

export function choose(sheet: AnswerSheet, label: string): AnswerSheet {
  return { ...sheet, answers: replaceAt(sheet.answers, sheet.step, [label]), step: sheet.step + 1 }
}

export function toggle(sheet: AnswerSheet, label: string): AnswerSheet {
  const current = answerAt(sheet, sheet.step)
  const next = current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
  return { ...sheet, answers: replaceAt(sheet.answers, sheet.step, next) }
}

export function draft(sheet: AnswerSheet, text: string): AnswerSheet {
  return { ...sheet, drafts: replaceAt(sheet.drafts, sheet.step, text) }
}

export function commitDraft(sheet: AnswerSheet, multiple: boolean): AnswerSheet {
  const text = (sheet.drafts[sheet.step] ?? "").trim()
  if (!text) return { ...sheet, editing: false }
  if (!multiple) return { ...choose(draft(sheet, text), text), editing: false }
  const current = answerAt(sheet, sheet.step)
  const answers = current.includes(text) ? current : [...current, text]
  return { ...sheet, answers: replaceAt(sheet.answers, sheet.step, answers), editing: false }
}

export function finalAnswers(sheet: AnswerSheet, questionCount: number): QuestionAnswer[] {
  return Array.from({ length: questionCount }, (_, index) => answerAt(sheet, index))
}
