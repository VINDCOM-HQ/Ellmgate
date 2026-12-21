import { test, expect } from "../../support/harness"
import { approvalButtons, approvalPrompt, documentRoot, useScheme, type Scheme } from "../../pages/policy"
import { askingAgentLabel, captureSubAgentScreen, openRootSession, questionPrompt } from "../../pages/sub-agents"
import { dom } from "../../support/dom-hooks"
import { uniqueLabel, withSession } from "../../support/sessions"
import { offerApproval, sent } from "../../support/policy-engine"
import {
  SUB_AGENT_COMMAND,
  SUB_AGENT_QUESTION,
  offerQuestions,
  subAgentApproval,
  subAgentQuestion,
} from "../../support/sub-agent-requests"
import { en } from "../../support/ui-strings"
import { strings as kit } from "@ellmgate-ai/ui/locales/en"

const ASKED_BY = en["chat.subAgent.askedBy"].replace("{{agent}}", "explore")
const SCHEMES: readonly Scheme[] = ["light", "dark"]

test.describe("sub-agent requests", () => {
  test("a sub-agent's question shows in the conversation that started it and the answer goes to that question", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e sub-agent question"), async ({ id }) => {
      const question = subAgentQuestion(id)
      const log = await offerQuestions(page, [question])
      await openRootSession(page, worktree, id, dom.questionFrame)

      await expect(questionPrompt(page)).toContainText(SUB_AGENT_QUESTION)
      await expect(askingAgentLabel(questionPrompt(page))).toHaveText(ASKED_BY)

      const panel = page.getByRole("region", { name: "Questions", exact: true })
      const choice = panel.getByRole("button", { name: /^tests\/fixtures/ })
      await choice.focus()
      await choice.press("Enter")
      await expect
        .poll(() => sent(log, "POST", `/questions/${question.id}/answer`).map((entry) => entry.body))
        .toEqual([{ answers: [["tests/fixtures"]] }])
      await expect(questionPrompt(page)).toHaveCount(0)
      await expect(page.locator(dom.composer)).toBeVisible()
    })
  })

  test("a sub-agent's approval names the agent and the decision goes to that approval", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e sub-agent approval"), async ({ id }) => {
      const approval = subAgentApproval(id)
      const log = await offerApproval(page, approval, { refuseSessionApproval: false })
      await openRootSession(page, worktree, id, dom.permissionFrame)

      await expect(approvalPrompt(page)).toContainText(SUB_AGENT_COMMAND)
      await expect(askingAgentLabel(approvalPrompt(page))).toHaveText(ASKED_BY)
      await approvalButtons(page).filter({ hasText: kit["kit.permit.once"] }).click()
      await expect
        .poll(() => sent(log, "POST", `/approvals/${approval.id}/decision`).map((entry) => entry.body))
        .toEqual([{ decision: "allow_once" }])
    })
  })

  test("another conversation's sub-agent requests stay out of this conversation", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e foreign sub-agent"), async ({ id }) => {
      await offerQuestions(page, [subAgentQuestion("sn_01jcz8k3m5n6p7q8r9s0e2e999")])
      await openRootSession(page, worktree, id, dom.composer)
      await expect(page.locator(dom.composer)).toBeVisible()
      await expect(questionPrompt(page)).toHaveCount(0)
    })
  })
})

for (const scheme of SCHEMES) {
  test.describe(`sub-agent request screens in ${scheme}`, () => {
    test.beforeEach(async ({ page }) => {
      await useScheme(page, scheme)
    })

    test(`render a labelled sub-agent question with keyboard focus in ${scheme}`, async ({
      page,
      engine,
      worktree,
    }) => {
      await withSession(engine, uniqueLabel(`e2e sub-agent screen ${scheme}`), async ({ id }) => {
        await offerQuestions(page, [subAgentQuestion(id)])
        await openRootSession(page, worktree, id, dom.questionFrame)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(askingAgentLabel(questionPrompt(page))).toBeVisible()
        const panel = page.getByRole("region", { name: "Questions", exact: true })
        await panel.getByRole("button", { name: /^tests\/fixtures/ }).focus()
        await page.keyboard.press("Tab")
        await page.keyboard.press("Shift+Tab")
        await expect(panel.getByRole("button", { name: /^tests\/fixtures/ })).toBeFocused()
        await captureSubAgentScreen(page, "question-focus", scheme)
      })
    })

    test(`render a labelled sub-agent approval with reduced motion in ${scheme}`, async ({
      page,
      engine,
      worktree,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" })
      await withSession(engine, uniqueLabel(`e2e sub-agent approval screen ${scheme}`), async ({ id }) => {
        await offerApproval(page, subAgentApproval(id), { refuseSessionApproval: false })
        await openRootSession(page, worktree, id, dom.permissionFrame)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(askingAgentLabel(approvalPrompt(page))).toBeVisible()
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true)
        await captureSubAgentScreen(page, "approval-reduced-motion", scheme)
      })
    })
  })
}
