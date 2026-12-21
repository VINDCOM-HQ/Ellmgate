import { test, expect } from "../../support/harness"
import { approvalPrompt, documentRoot, useScheme, type Scheme } from "../../pages/policy"
import { questionPrompt } from "../../pages/sub-agents"
import { typeIntoComposer, waitForWorkingFolder } from "../../pages/composer"
import {
  captureHarnessScreen,
  expandSubAgents,
  improvementCard,
  openConversation,
  subAgentTree,
  triggerResults,
} from "../../pages/harness-views"
import { dom } from "../../support/dom-hooks"
import { offerApproval, sent } from "../../support/policy-engine"
import { seedUserMessage, uniqueLabel, withSession } from "../../support/sessions"
import { offerQuestions, subAgentQuestion } from "../../support/sub-agent-requests"
import {
  LESSON_ID,
  REVIEWER_SESSION,
  after,
  answerLessons,
  frameOf,
  harnessCheckApproval,
  loopProgress,
  offerImprovement,
  offerImprovementLoop,
  pendingLesson,
  recordNotifications,
  resultIdOf,
  scriptEvents,
  seededPrompts,
  serveAsSubAgent,
  serveSessionUsage,
  serveSubAgents,
  serveTriggerResults,
  subAgentTree as treeFor,
} from "../../support/harness-views"
import { en } from "../../support/ui-strings"

const SCHEMES: readonly Scheme[] = ["light", "dark"]

test.describe("phase 7 harness views", () => {
  test("the sub-agent tree shows each sub-agent's status, scope and cost and opens its session", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e sub-agent tree"), async ({ id }) => {
      await serveSubAgents(page, id, treeFor(id))
      await openConversation(page, worktree, id)

      await expect(page.locator(dom.subAgentWaiting)).toHaveText("1 waiting on you")
      const rows = await expandSubAgents(page)
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(0)).toContainText("explore")
      await expect(rows.nth(0)).toContainText("Waiting on you")
      await expect(rows.nth(0)).toContainText("$0.07")
      await expect(rows.nth(1)).toContainText("tests/fixtures/**")
      await expect(rows.nth(1)).toContainText("+1 more")

      await rows.nth(1).locator(dom.openSubAgent).click()
      await expect(page).toHaveURL(new RegExp(`/session/${REVIEWER_SESSION}$`))
    })
  })

  test("the title row shows the chat's own cost, the cost with sub-agents and a breakdown by agent", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e session cost"), async ({ id }) => {
      await seedUserMessage(engine, id, "What did this chat cost?")
      await serveSessionUsage(page, id)
      await openConversation(page, worktree, id)
      const cost = page.getByRole("button", { name: /Cost \$0\.12 · \$0\.19 with sub-agents/ })
      await expect(cost).toBeVisible()
      await cost.click()
      const details = page.locator('[data-slot="session-cost-details"]')
      await expect(details).toContainText("code-review")
      await expect(details).toContainText("$0.04")
    })
  })

  test("harness check results show under the running turn with their outcome and exit code", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e trigger results"), async ({ id }) => {
      await seedUserMessage(engine, id, "Fix the lint errors")
      const events = await scriptEvents(page)
      await openConversation(page, worktree, id)
      await expect(page.locator(`[data-message-id]`).first()).toBeVisible()

      events.push([
        frameOf("harness.trigger.ran", worktree, {
          resultId: resultIdOf(1),
          sessionId: id,
          event: "before_finish",
          action: "run_script",
          name: "lint",
          outcome: "failed",
          exitCode: 2,
        }),
        frameOf("harness.trigger.ran", worktree, {
          resultId: resultIdOf(2),
          sessionId: "sn_01jcz8k3m5n6p7q8r9s0e2e299",
          rootSessionId: id,
          event: "file_changed",
          action: "delegate_check",
          name: "code-review",
          outcome: "delegated",
          childSessionId: REVIEWER_SESSION,
        }),
      ])

      await expect(triggerResults(page)).toHaveCount(2)
      await expect(triggerResults(page).nth(0)).toHaveAttribute("data-outcome", "failed")
      await expect(triggerResults(page).nth(0)).toContainText("lint")
      await expect(triggerResults(page).nth(0)).toContainText("before finishing")
      await expect(triggerResults(page).nth(0)).toContainText("exit code 2")
      await expect(triggerResults(page).nth(1)).toContainText("Reviewer started")
    })
  })

  test("a reopened chat shows its earlier harness check results under the turns they followed, each once", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e earlier trigger results"), async ({ id }) => {
      await seedUserMessage(engine, id, "Fix the lint errors")
      await seedUserMessage(engine, id, "Now fix the tests")
      await expect.poll(async () => (await seededPrompts(engine, id)).length).toBe(2)
      const [first, second] = await seededPrompts(engine, id)
      if (!first || !second) throw new Error("the seeded prompts are missing")
      const check = { sessionId: id, event: "before_finish", action: "run_script" } as const
      const subAgent = "sn_01jcz8k3m5n6p7q8r9s0e2e299"
      const listed = await serveTriggerResults(page, id, [
        {
          ...check,
          resultId: resultIdOf(11),
          name: "lint",
          outcome: "failed",
          exitCode: 2,
          createdAt: after(first, 1),
          messageId: first.id,
        },
        { ...check, resultId: resultIdOf(12), name: "tests", outcome: "passed", createdAt: after(second, 1) },
        {
          resultId: resultIdOf(13),
          sessionId: subAgent,
          rootSessionId: id,
          event: "file_changed",
          action: "delegate_check",
          name: "code-review",
          outcome: "delegated",
          childSessionId: REVIEWER_SESSION,
          createdAt: after(first, 2),
          messageId: "mg_01jcz8k3m5n6p7q8r9s0e2e299",
        },
      ])
      const events = await scriptEvents(page)
      await openConversation(page, worktree, id)

      const firstResults = page.locator(`[data-message-id="${first.id}"] ${dom.triggerResult}`)
      const secondResults = page.locator(`[data-message-id="${second.id}"] ${dom.triggerResult}`)
      await expect(firstResults).toHaveCount(2)
      await expect(firstResults.nth(0)).toContainText("exit code 2")
      await expect(firstResults.nth(1)).toContainText("Reviewer started")
      await expect(secondResults).toHaveCount(1)
      await expect(secondResults.nth(0)).toHaveAttribute("data-outcome", "passed")
      expect(sent(listed, "GET", `/sessions/${id}/trigger-results`).length).toBeGreaterThan(0)

      events.push([
        frameOf("harness.trigger.ran", worktree, {
          ...check,
          resultId: resultIdOf(12),
          name: "tests",
          outcome: "passed",
        }),
        frameOf("harness.trigger.ran", worktree, {
          ...check,
          resultId: resultIdOf(14),
          name: "tests",
          outcome: "passed",
        }),
      ])
      await expect(secondResults).toHaveCount(2)
      await expect(triggerResults(page)).toHaveCount(4)
    })
  })

  test("Improve stays hidden when the agent does not offer the loop", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e improve hidden"), async ({ id }) => {
      await openConversation(page, worktree, id)
      await waitForWorkingFolder(page)
      await typeIntoComposer(page, "Make the flaky test reliable")
      await expect(page.locator(dom.promptSend)).toBeEnabled()
      await expect(page.locator(dom.promptImprove)).toHaveCount(0)
    })
  })

  test("Improve stays hidden in a sub-agent's session", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e improve parent"), async ({ id: parentId }) => {
      await withSession(engine, uniqueLabel("e2e improve sub-agent"), async ({ id }) => {
        await offerImprovementLoop(page)
        await serveAsSubAgent(page, id, parentId)
        await openConversation(page, worktree, id)
        await waitForWorkingFolder(page)
        await typeIntoComposer(page, "Make the flaky test reliable")
        await expect(page.locator(dom.promptSend)).toBeEnabled()
        await expect(page.locator(dom.promptImprove)).toHaveCount(0)
      })
    })
  })

  test("Improve explains when the loop is unavailable, then shows progress and keeps the lesson", async ({
    page,
    engine,
    worktree,
  }) => {
    test.setTimeout(90_000)
    await withSession(engine, uniqueLabel("e2e improvement"), async ({ id }) => {
      await offerImprovementLoop(page)
      const improvements = await offerImprovement(page, id, [409, 202])
      const lessons = await answerLessons(page)
      const events = await scriptEvents(page)
      await openConversation(page, worktree, id)
      await waitForWorkingFolder(page)

      await typeIntoComposer(page, "Make the flaky test reliable")
      await page.locator(dom.promptImprove).click()
      await expect(page.getByText(en["chat.improve.unavailable.title"])).toBeVisible()
      await expect(page.locator(dom.composer)).toContainText("Make the flaky test reliable")

      await page.locator(dom.promptImprove).click()
      await expect.poll(() => sent(improvements, "POST", `/sessions/${id}/improvements`).length).toBe(2)

      events.push([frameOf("improvement.progress", worktree, loopProgress(id))])
      await expect(page.locator(dom.improvementPhase)).toHaveText(en["chat.improve.phase.probing"])
      await expect(page.locator(dom.improvementAttempt)).toHaveCount(2)
      await expect(page.locator(dom.improvementAttempt).nth(0)).toContainText(en["chat.harness.probeBase"])
      await expect(page.locator(dom.improvementAttempt).nth(1)).toContainText("Improvement attempt 1")
      await expect(improvementCard(page).getByRole("meter")).toHaveAttribute("aria-valuenow", "17")
      await typeIntoComposer(page, "Try another approach")
      await expect(page.locator(dom.promptSend)).toBeEnabled()
      await expect(page.locator(dom.promptImprove)).toHaveCount(0)

      events.push([
        frameOf(
          "improvement.progress",
          worktree,
          loopProgress(id, { phase: "finished", costUsd: 0.4, pendingLesson: pendingLesson(id) }),
        ),
      ])
      await expect(page.locator(dom.pendingLesson)).toContainText("Run the targeted tests before the full suite.")
      await expect(page.locator(dom.promptImprove)).toBeVisible()
      await page.locator(dom.keepLesson).click()
      await expect.poll(() => sent(lessons, "POST", `/lessons/${LESSON_ID}/confirmation`).length).toBe(1)
      await expect(page.locator(dom.pendingLesson)).toHaveCount(0)
    })
  })

  test("a background sub-agent's question leaves the message box usable", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e background question"), async ({ id }) => {
      await offerQuestions(page, [subAgentQuestion(id)])
      await openConversation(page, worktree, id)
      await expect(questionPrompt(page)).toBeVisible()
      await expect(page.locator(dom.composer)).toBeVisible()
      await waitForWorkingFolder(page)
      await typeIntoComposer(page, "Carry on with the docs meanwhile")
      await expect(page.locator(dom.composer)).toContainText("Carry on with the docs meanwhile")
    })
  })

  test("the open session's own question still blocks the message box", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e own question"), async ({ id }) => {
      await offerQuestions(page, [{ ...subAgentQuestion(id), sessionId: id, rootSessionId: undefined, agent: undefined }])
      await openConversation(page, worktree, id)
      await expect(questionPrompt(page)).toBeVisible()
      await expect(page.locator(dom.composer)).toHaveCount(0)
    })
  })

  test("an approval asked by a harness check names the check and when it ran", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e harness check approval"), async ({ id }) => {
      await offerApproval(page, harnessCheckApproval(id), { refuseSessionApproval: false })
      await openConversation(page, worktree, id)
      await expect(approvalPrompt(page).locator(dom.requestOrigin)).toHaveText("Harness check lint before finishing")
    })
  })
})

test.describe("waiting notifications", () => {
  test("an unfocused window gets one OS notification per waiting item", async ({ page, engine, worktree }) => {
    const notifications = await recordNotifications(page, false)
    await withSession(engine, uniqueLabel("e2e notify unfocused"), async ({ id }) => {
      const events = await scriptEvents(page)
      await openConversation(page, worktree, id)
      const approval = frameOf("approval.requested", worktree, { approval: harnessCheckApproval(id) })
      events.push([approval, approval])
      events.push([frameOf("improvement.progress", worktree, loopProgress(id, { phase: "finished", pendingLesson: pendingLesson(id) }))])
      await expect.poll(async () => (await notifications()).map((entry) => entry.title)).toEqual([
        en["attention.approval.title"],
        en["attention.lesson.title"],
      ])
      expect((await notifications())[0]?.href).toContain(`/session/${id}`)
    })
  })

  test("a focused window gets no OS notification", async ({ page, engine, worktree }) => {
    const notifications = await recordNotifications(page, true)
    await withSession(engine, uniqueLabel("e2e notify focused"), async ({ id }) => {
      const events = await scriptEvents(page)
      await openConversation(page, worktree, id)
      events.push([frameOf("approval.requested", worktree, { approval: harnessCheckApproval(id) })])
      await expect(approvalPrompt(page)).toBeVisible()
      expect(await notifications()).toEqual([])
    })
  })
})

for (const scheme of SCHEMES) {
  test.describe(`harness view screens in ${scheme}`, () => {
    test.beforeEach(async ({ page }) => {
      await useScheme(page, scheme)
      await page.emulateMedia({ reducedMotion: "reduce" })
    })

    test(`render the sub-agent tree, trigger results and loop progress in ${scheme}`, async ({
      page,
      engine,
      worktree,
    }) => {
      await withSession(engine, uniqueLabel(`e2e harness screen ${scheme}`), async ({ id }) => {
        await seedUserMessage(engine, id, "Fix the lint errors")
        await serveSubAgents(page, id, treeFor(id))
        await serveSessionUsage(page, id)
        const events = await scriptEvents(page)
        await openConversation(page, worktree, id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true)
        events.push([
          frameOf("harness.trigger.ran", worktree, {
            resultId: resultIdOf(1),
            sessionId: id,
            event: "before_finish",
            action: "run_script",
            name: "lint",
            outcome: "failed",
            exitCode: 2,
          }),
          frameOf("harness.trigger.ran", worktree, {
            resultId: resultIdOf(2),
            sessionId: id,
            event: "file_changed",
            action: "delegate_check",
            name: "code-review",
            outcome: "delegated",
            childSessionId: REVIEWER_SESSION,
          }),
        ])
        await expect(triggerResults(page)).toHaveCount(2)
        await captureHarnessScreen(page, "trigger-results", scheme)

        events.push([
          frameOf("improvement.progress", worktree, loopProgress(id, { phase: "finished", pendingLesson: pendingLesson(id) })),
        ])
        await expect(page.locator(dom.pendingLesson)).toBeVisible()
        await expandSubAgents(page)
        await page.keyboard.press("Tab")
        await expect(page.locator(dom.openSubAgent).first()).toBeFocused()
        await captureHarnessScreen(page, "sub-agent-focus", scheme)
        await page.locator(dom.discardLesson).focus()
        await page.keyboard.press("Tab")
        await expect(page.locator(dom.keepLesson)).toBeFocused()
        await captureHarnessScreen(page, "lesson-focus", scheme)
        await page.getByRole("button", { name: /Cost \$0\.12/ }).click()
        await expect(page.locator('[data-slot="session-cost-details"]')).toBeVisible()
        await captureHarnessScreen(page, "cost-popover", scheme)
        await expect(subAgentTree(page)).toBeVisible()
      })
    })

    test(`render earlier check results and a focused Improve in ${scheme}`, async ({ page, engine, worktree }) => {
      await withSession(engine, uniqueLabel(`e2e earlier results screen ${scheme}`), async ({ id }) => {
        await seedUserMessage(engine, id, "Fix the lint errors")
        const [prompt] = await seededPrompts(engine, id)
        if (!prompt) throw new Error("the seeded prompt is missing")
        const check = { sessionId: id, event: "before_finish", action: "run_script" } as const
        await serveTriggerResults(page, id, [
          {
            ...check,
            resultId: resultIdOf(21),
            name: "lint",
            outcome: "failed",
            exitCode: 1,
            createdAt: after(prompt, 1),
          },
          { ...check, resultId: resultIdOf(22), name: "tests", outcome: "passed", createdAt: after(prompt, 2) },
        ])
        await offerImprovementLoop(page)
        await openConversation(page, worktree, id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(triggerResults(page)).toHaveCount(2)
        await captureHarnessScreen(page, "earlier-trigger-results", scheme)

        await waitForWorkingFolder(page)
        await typeIntoComposer(page, "Make the flaky test reliable")
        await page.locator(dom.promptSend).focus()
        await page.keyboard.press("Shift+Tab")
        await expect(page.locator(dom.promptImprove)).toBeFocused()
        await captureHarnessScreen(page, "improve-focus", scheme)
      })
    })
  })
}
