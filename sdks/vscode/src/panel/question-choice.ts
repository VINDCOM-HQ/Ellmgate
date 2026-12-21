import type { PendingQuestion } from "./protocol"

export function validQuestionAnswers(question: PendingQuestion, answers: string[][]): boolean {
  return answers.length === question.items.length && question.items.every((item, index) => {
    const group = answers.at(index) ?? []
    if (group.length === 0 || (!item.allowMultiple && group.length !== 1) || new Set(group).size !== group.length) {
      return false
    }
    const offered = new Set(item.choices.map((choice) => choice.label))
    const custom = group.filter((answer) => !offered.has(answer))
    return group.every((answer) => answer.trim().length > 0) &&
      custom.length <= (item.allowCustom === false ? 0 : 1)
  })
}
