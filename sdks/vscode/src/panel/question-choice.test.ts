import { describe, expect, it } from "bun:test"
import type { PendingQuestion } from "./protocol"
import { validQuestionAnswers } from "./question-choice"

const question: PendingQuestion = {
  id: "qn_01jcz8k3m5n6p7q8r9s0t00001",
  sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
  items: [
    { text: "Format?", heading: "", choices: [{ label: "PDF", description: "" }], allowCustom: false },
    { text: "Sections?", heading: "", choices: [{ label: "Summary", description: "" }, { label: "Appendix", description: "" }], allowMultiple: true },
  ],
}

describe("verifying question answers against the engine prompt", () => {
  it("accepts single and multiple picks with one optional custom answer", () => {
    expect(validQuestionAnswers(question, [["PDF"], ["Summary", "Appendix", "Changelog"]])).toBe(true)
  })

  it("rejects invalid cardinality or choices", () => {
    for (const invalid of [
      [["PDF"]],
      [["PDF"], []],
      [["PDF", "PDF"], ["Summary"]],
      [["Other"], ["Summary"]],
      [["PDF"], ["Other", "Extra"]],
      [["PDF"], ["Appendix", "Appendix"]],
      [["PDF"], ["  "]],
    ]) expect(validQuestionAnswers(question, invalid)).toBe(false)
  })
})
