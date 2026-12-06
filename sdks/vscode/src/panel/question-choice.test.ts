import { describe, it, expect } from "bun:test"
import {
  askQuestions,
  pickItems,
  toQuestionRequest,
  TYPE_OWN_ANSWER,
  type QuestionInfo,
  type QuestionPickItem,
  type QuestionUi,
} from "./question-choice"

function fakeUi(
  picks: Array<(items: QuestionPickItem[]) => QuestionPickItem[] | undefined>,
  typed: Array<string | undefined> = [],
): QuestionUi & { asked: string[] } {
  const asked: string[] = []
  let pickIndex = 0
  let typeIndex = 0
  return {
    asked,
    pick: async (question: QuestionInfo, items: QuestionPickItem[]) => {
      asked.push(question.question)
      const choose = picks[pickIndex++]
      return choose ? choose(items) : undefined
    },
    type: async () => typed[typeIndex++],
  }
}

function requested(id: string, items: unknown[]): Record<string, unknown> {
  return { question: { id, sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001", items } }
}

const modeSwitch = {
  question: {
    id: "qn_01jcz8k3m5n6p7q8r9s0t00001",
    sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
    toolCall: { messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001", callId: "c1" },
    items: [
      {
        text: "Hand this over to the plan agent?",
        heading: "Plan Mode",
        allowCustom: false,
        choices: [
          { label: "Yes", description: "Plan first" },
          { label: "No", description: "Stay with build" },
        ],
      },
    ],
  },
}

describe("toQuestionRequest", () => {
  it("accepts a mode-switch question and defaults the optional fields", () => {
    const request = toQuestionRequest(modeSwitch)
    expect(request?.id).toBe("qn_01jcz8k3m5n6p7q8r9s0t00001")
    expect(request?.questions[0]?.question).toBe("Hand this over to the plan agent?")
    expect(request?.questions[0]?.header).toBe("Plan Mode")
    expect(request?.questions[0]?.custom).toBe(false)
    expect(request?.questions[0]?.multiple).toBe(false)
  })

  it("rejects a request without an id or questions", () => {
    expect(toQuestionRequest({})).toBeUndefined()
    expect(toQuestionRequest(requested("qn_01jcz8k3m5n6p7q8r9s0t00001", []))).toBeUndefined()
    expect(toQuestionRequest({ question: { id: 3, items: modeSwitch.question.items } })).toBeUndefined()
  })

  it("treats a question without the custom flag as allowing a typed answer", () => {
    const request = toQuestionRequest(
      requested("qn_01jcz8k3m5n6p7q8r9s0t00001", [{ text: "Which?", heading: "", choices: [] }]),
    )
    expect(request?.questions[0]?.custom).toBe(true)
  })
})

describe("pickItems", () => {
  it("adds the typed answer row only when the question allows it", () => {
    const request = toQuestionRequest(modeSwitch)
    const question = request?.questions[0]
    if (!question) throw new Error("question missing")
    expect(pickItems(question).map((item) => item.label)).toEqual(["Yes", "No"])
    expect(pickItems({ ...question, custom: true }).map((item) => item.label)).toEqual(["Yes", "No", TYPE_OWN_ANSWER])
  })
})

describe("askQuestions", () => {
  it("answers a mode switch with the picked label", async () => {
    const request = toQuestionRequest(modeSwitch)
    if (!request) throw new Error("request missing")
    const ui = fakeUi([(items) => items.filter((item) => item.label === "Yes")])
    expect(await askQuestions(ui, request)).toEqual({ kind: "answered", answers: [["Yes"]] })
  })

  it("asks every question in order and keeps multiple picks and typed text", async () => {
    const request = toQuestionRequest(
      requested("qn_01jcz8k3m5n6p7q8r9s0t00001", [
        {
          text: "First?",
          heading: "",
          choices: [
            { label: "A", description: "" },
            { label: "B", description: "" },
          ],
          allowMultiple: true,
        },
        { text: "Second?", heading: "", choices: [{ label: "C", description: "" }] },
      ]),
    )
    if (!request) throw new Error("request missing")
    const ui = fakeUi(
      [(items) => items.filter((item) => item.label === "A"), (items) => items.filter((item) => item.custom)],
      ["my own words"],
    )
    expect(await askQuestions(ui, request)).toEqual({ kind: "answered", answers: [["A"], ["my own words"]] })
    expect(ui.asked).toEqual(["First?", "Second?"])
  })

  it("is dismissed when the user closes a pick or leaves the typed answer empty", async () => {
    const request = toQuestionRequest(modeSwitch)
    if (!request) throw new Error("request missing")
    expect(await askQuestions(fakeUi([() => undefined]), request)).toEqual({ kind: "dismissed" })
    expect(await askQuestions(fakeUi([() => []]), request)).toEqual({ kind: "dismissed" })
    const typed = toQuestionRequest(
      requested("qn_01jcz8k3m5n6p7q8r9s0t00001", [{ text: "Which?", heading: "", choices: [] }]),
    )
    if (!typed) throw new Error("request missing")
    expect(await askQuestions(fakeUi([(items) => items], ["  "]), typed)).toEqual({ kind: "dismissed" })
  })
})
