import { test, expect } from "../../support/harness"
import { submitComposer } from "../../pages/composer"
import {
  ASSISTANT_INTERACTION_CUSTOM,
  ASSISTANT_INTERACTION_NOTE,
  ASSISTANT_INTERACTION_PROMPT,
  ASSISTANT_INTERACTION_REPLY,
} from "../../support/assistant-interaction"
import { engineClient } from "../../support/engine"
import { sessionIdFromUrl } from "../../support/routes"
import { deleteSession } from "../../support/sessions"

test("an assistant can show a plan and resume after single, multiple and custom answers", async ({
  page, inScratchProject,
}) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 660, height: 720 })
  await inScratchProject(async ({ root }) => {
    const replies: unknown[] = []
    const answerRoute = /\/api\/v1\/questions\/[^/]+\/answer$/
    await page.route(answerRoute, (route) => {
      replies.push(route.request().postDataJSON())
      if (replies.length === 1) return route.fulfill({ status: 503, json: { error: { message: "Temporary test refusal" } } })
      return route.fallback()
    })
    const questions = page.getByRole("region", { name: "Questions", exact: true })
    const plan = page.locator('[data-slot="current-plan"]')
    const custom = "Write my own answer"
    try {
      await submitComposer(page, ASSISTANT_INTERACTION_PROMPT)
      await expect(questions.getByText("Which release channel should we use?")).toBeVisible()
      const id = sessionIdFromUrl(page.url())
      if (!id) throw new Error("No session ID after sending the prompt")
      await expect.poll(async () =>
        (await engineClient(root).getSessionPlan({ sessionId: id })).data?.data.find((item) => item.id === "answers")?.status,
      ).toBe("in_progress")

      const preview = questions.getByRole("button", { name: /^Preview/ })
      await preview.focus()
      await preview.press("Enter")
      await expect(questions.getByText("Which checks should we run?")).toBeVisible()
      const unit = questions.getByRole("button", { name: /^Unit tests/ })
      const browser = questions.getByRole("button", { name: /^Browser tests/ })
      await unit.click()
      await browser.click()
      await expect(unit).toHaveAttribute("aria-pressed", "true")
      await expect(browser).toHaveAttribute("aria-pressed", "true")
      expect(await questions.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await questions.getByRole("button", { name: custom, exact: true }).click()
      await questions.getByRole("textbox", { name: custom }).fill(ASSISTANT_INTERACTION_CUSTOM)
      await questions.getByRole("button", { name: "Add", exact: true }).click()
      await expect(questions.getByRole("button", { name: ASSISTANT_INTERACTION_CUSTOM })).toHaveAttribute("aria-pressed", "true")
      await questions.getByRole("button", { name: "Next", exact: true }).click()

      await expect(questions.getByText("Is there anything else we should know?")).toBeVisible()
      await questions.getByRole("button", { name: custom, exact: true }).click()
      const written = questions.getByRole("textbox", { name: custom })
      await written.fill(ASSISTANT_INTERACTION_NOTE)
      await written.press("Enter")

      const submitted = { answers: [["Preview"], ["Unit tests", "Browser tests", ASSISTANT_INTERACTION_CUSTOM], [ASSISTANT_INTERACTION_NOTE]] }
      const send = questions.getByRole("button", { name: "Send", exact: true })
      await expect(questions).toContainText(ASSISTANT_INTERACTION_NOTE)
      await send.click()
      await expect.poll(() => replies).toEqual([submitted])
      await expect(questions.getByRole("alert")).toBeVisible()
      await expect(questions).toContainText(ASSISTANT_INTERACTION_NOTE)
      await send.click()
      await expect.poll(() => replies).toEqual([submitted, submitted])
      await expect(questions).toHaveCount(0)
      const reply = page.getByRole("log").getByRole("paragraph").filter({ hasText: ASSISTANT_INTERACTION_REPLY })
      await expect(reply).toBeVisible()
      await expect(plan.locator("summary")).toContainText("To-do list")
      await plan.locator("summary").click()
      const done = plan.getByRole("listitem").filter({ hasText: "Collect release decisions" })
      await expect(done).toContainText("Completed")
    } finally {
      await page.unroute(answerRoute)
      const id = sessionIdFromUrl(page.url())
      if (id) await deleteSession(engineClient(root), id)
    }
  })
})
