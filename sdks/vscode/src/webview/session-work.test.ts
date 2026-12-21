import { afterAll, beforeAll, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { h, render } from "preact"
import { act } from "preact/test-utils"
import type { PendingQuestion, SessionPlanItem } from "../panel/protocol"
import { QuestionCard, SessionPlan } from "./session-work"

beforeAll(() => GlobalRegistrator.register())
afterAll(async () => {
  render(null, document.body)
  await GlobalRegistrator.unregister()
})

const question: PendingQuestion = {
  id: "qn_01jcz8k3m5n6p7q8r9s0t00001",
  sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
  items: [
    { text: "Preferred file format?", heading: "Format", choices: [{ label: "PDF", description: "Ready to share" }], allowCustom: false },
    { text: "Which sections should be included?", heading: "", choices: [
      { label: "Summary", description: "Key points" }, { label: "Appendix", description: "Supporting detail" },
    ], allowMultiple: true },
  ],
}

it("renders accessible narrow-panel choices, review, and preserved custom answers after retry", () => {
  const sent: Array<string[][] | undefined> = []
  let pending = false
  let retry = false
  const mount = () => act(() => render(h(QuestionCard, {
    key: question.id,
    request: question,
    pending,
    retry,
    disconnected: false,
    onReply: (answers?: string[][]) => sent.push(answers),
  }), document.body))
  document.body.style.width = "260px"
  mount()

  const button = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((item) => item.textContent === label)!
  const click = (label: string) => act(() => button(label).click())
  const choice = (name: string) =>
    Array.from(document.querySelectorAll<HTMLLabelElement>(".eg-question-choice"))
      .find((entry) => entry.textContent?.includes(name))!.querySelector("input")!

  expect(document.querySelector("h2")?.textContent).toBe("Questions")
  expect(document.querySelector("legend")?.textContent).toContain("Preferred file format?")
  expect(choice("PDF").type).toBe("radio")
  expect(button("Next").disabled).toBe(true)
  act(() => choice("PDF").click())
  click("Next")
  expect(document.querySelector('[role="status"]')?.textContent).toBe("Question 2 of 2")
  expect(choice("Summary").type).toBe("checkbox")
  for (const label of ["Summary", "Appendix", "Write my own answer"]) act(() => choice(label).click())
  expect(button("Review answers").disabled).toBe(true)
  const answer = document.querySelector("textarea")!
  act(() => {
    answer.value = "  Changelog  "
    answer.dispatchEvent(new Event("input", { bubbles: true }))
  })
  click("Review answers")
  expect(document.querySelector(".eg-question-review")?.textContent).toContain("Changelog")
  click("Send answers")
  expect(sent).toEqual([[["PDF"], ["Summary", "Appendix", "Changelog"]]])

  pending = true
  mount()
  expect(button("Sending…").disabled).toBe(true)
  pending = false
  retry = true
  mount()
  expect(document.body.textContent).toContain("Could not send your response")
  expect(document.querySelector(".eg-question-review")?.textContent).toContain("Changelog")
  click("Retry")
  expect(sent[1]).toEqual(sent[0])
})

it("names the sub-agent that asked, under the heading, and nothing for the chat's own question", () => {
  const mount = (askedBy?: string) => act(() => render(h(QuestionCard, {
    key: question.id + String(askedBy),
    request: question,
    askedBy,
    pending: false,
    retry: false,
    disconnected: false,
    onReply: () => undefined,
  }), document.body))
  mount("Asked by the explore sub-agent")
  const label = document.querySelector(".eg-question-asked-by")
  expect(label?.textContent).toBe("Asked by the explore sub-agent")
  expect(document.querySelector("section")?.getAttribute("aria-describedby")).toBe(label?.id)
  mount(undefined)
  expect(document.querySelector(".eg-question-asked-by")).toBeNull()
  expect(document.querySelector("section")?.hasAttribute("aria-describedby")).toBe(false)
})

it("renders the plan status, summary, and ordered task content", () => {
  const items: SessionPlanItem[] = [
    { id: "one", content: "Collect requirements", priority: "high", status: "completed" },
    { id: "two", content: "Draft the report", priority: "medium", status: "in_progress" },
  ]
  act(() => render(h(SessionPlan, { items }), document.body))
  expect(document.querySelector("summary")?.textContent).toContain("1 of 2 completed")
  expect(document.querySelector("summary")?.textContent).toContain("In progress · Draft the report")
  expect([...document.querySelectorAll(".eg-plan-items > li")].map((item) => item.getAttribute("data-status")))
    .toEqual(["completed", "in_progress"])
})

it("shows harness and improvement labels under the heading as text, with names as code", () => {
  act(() => render(h(QuestionCard, {
    key: "labelled",
    request: question,
    askedBy: "Asked by the build sub-agent",
    labels: ["Improvement attempt 2", "Harness check `<img src=x>` after finishing"],
    pending: false,
    retry: false,
    disconnected: false,
    onReply: () => undefined,
  }), document.body))
  const lines = [...document.querySelectorAll(".eg-question-asked-by")].map((line) => line.textContent)
  expect(lines).toEqual(["Asked by the build sub-agent", "Improvement attempt 2", "Harness check <img src=x> after finishing"])
  expect(document.querySelector(".eg-question-asked-by code")?.textContent).toBe("<img src=x>")
  expect(document.querySelector("img")).toBeNull()
  const described = (document.querySelector("section")?.getAttribute("aria-describedby") ?? "").split(" ")
  expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual(lines)
})
