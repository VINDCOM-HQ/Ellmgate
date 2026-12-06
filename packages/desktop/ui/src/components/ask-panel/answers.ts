export type AnswerSheet = string[][]

export function replaceAt<T>(list: readonly T[], index: number, value: T): T[] {
  const copy = [...list]
  copy[index] = value
  return copy
}

export function choicesAt(sheet: AnswerSheet, index: number): string[] {
  return sheet[index] ?? []
}

export function chooseOnly(sheet: AnswerSheet, index: number, label: string): AnswerSheet {
  return replaceAt(sheet, index, [label])
}

export function toggleChoice(sheet: AnswerSheet, index: number, label: string): AnswerSheet {
  const current = choicesAt(sheet, index)
  const next = current.includes(label) ? current.filter((entry) => entry !== label) : [...current, label]
  return replaceAt(sheet, index, next)
}

export function addChoice(sheet: AnswerSheet, index: number, label: string): AnswerSheet {
  const current = choicesAt(sheet, index)
  if (current.includes(label)) return replaceAt(sheet, index, [...current])
  return replaceAt(sheet, index, [...current, label])
}

export function completeSheet(questionCount: number, sheet: AnswerSheet): AnswerSheet {
  return Array.from({ length: questionCount }, (_, index) => choicesAt(sheet, index))
}

export function isSingleShot(questions: readonly { allowMultiple?: boolean }[]): boolean {
  return questions.length === 1 && questions[0]?.allowMultiple !== true
}

export function summarizeChoices(sheet: AnswerSheet, index: number): string {
  return choicesAt(sheet, index).join(", ")
}
