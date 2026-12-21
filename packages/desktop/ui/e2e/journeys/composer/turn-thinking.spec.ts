import { test, expect } from "../../support/harness"
import { withSession } from "../../support/sessions"
import { THINKING_PROMPT, THINKING_REPLY, THINKING_TEXT } from "../../support/turn-thinking"

test("each reply uses its recorded persona and keeps completed thinking separately available", async ({ page, engine, openSession }) => {
  await withSession(engine, "Historical reply personas", async ({ id }) => {
    await openSession(id)
    await engine.startTurn({ sessionId: id, sendMessageRequest: { agent: "plan", blocks: [{ type: "text", text: THINKING_PROMPT }] } })
    const first = page.locator('[data-slot="turn-message"]').filter({ hasText: THINKING_PROMPT })
    const disclosure = first.getByRole("button", { name: "Thinking", exact: true })
    const questions = page.getByRole("region", { name: "Questions", exact: true })
    await expect(questions).toBeVisible({ timeout: 30_000 })
    await expect(disclosure).toHaveAttribute("aria-expanded", "true")
    await expect(first.getByText(THINKING_TEXT, { exact: true })).toBeVisible()
    await questions.getByRole("button", { name: /^Preview/ }).click()
    await expect(first.getByRole("heading", { name: "Plan Agent", exact: true })).toBeVisible()
    await expect(first.locator('[data-slot="turn-reply"]').getByText(THINKING_REPLY, { exact: true })).toBeVisible()
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
    await disclosure.focus()
    await page.keyboard.press("Space")
    await expect(disclosure).toHaveAttribute("aria-expanded", "true")
    await expect(first.getByText(THINKING_TEXT, { exact: true })).toBeVisible()
    await page.keyboard.press("Enter")
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")

    await engine.startTurn({ sessionId: id, sendMessageRequest: { agent: "build", blocks: [{ type: "text", text: "Reply with exactly: SecondReply" }] } })
    const second = page.locator('[data-slot="turn-message"]').filter({ hasText: "SecondReply" }).last()
    await expect(second.getByRole("heading", { name: "Build Agent", exact: true })).toBeVisible()
    await expect(second.getByRole("button", { name: "Thinking", exact: true })).toHaveCount(0)
    await openSession(id)
    await expect(first.getByRole("heading", { name: "Plan Agent", exact: true })).toBeVisible()
    await expect(second.getByRole("heading", { name: "Build Agent", exact: true })).toBeVisible()
    await expect(disclosure).toHaveAttribute("aria-expanded", "false")
  })
})
