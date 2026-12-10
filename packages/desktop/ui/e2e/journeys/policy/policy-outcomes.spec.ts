import { test, expect } from "../../support/harness"
import { composer, submitComposer } from "../../pages/composer"
import {
  approvalButtons,
  approvalPrompt,
  backgroundProcesses,
  captureScreen,
  openSessionAwaitingApproval,
  documentRoot,
  policyHold,
  useScheme,
  type Scheme,
} from "../../pages/policy"
import { dom } from "../../support/dom-hooks"
import { uniqueLabel, withSession } from "../../support/sessions"
import { offerTestModels } from "../../support/offered-models"
import {
  acceptTurns,
  elevatedStatus,
  holdTurns,
  offerApproval,
  policyStoppedTurn,
  refuseTurnsForUpdate,
  reportExecution,
  sent,
  serveBackgroundProcesses,
  serveTranscript,
  sessionApproval,
} from "../../support/policy-engine"
import { en } from "../../support/ui-strings"
import { strings as kit } from "@ellmgate-ai/ui/locales/en"

const SCHEMES: readonly Scheme[] = ["light", "dark"]

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => values[name] ?? "")

test.describe("approval prompts", () => {
  test("Allow for this session covers only this exact command and goes away when an older engine refuses it", async ({
    page,
    engine,
    worktree,
  }) => {
    await withSession(engine, uniqueLabel("e2e session approval"), async ({ id }) => {
      const log = await offerApproval(page, sessionApproval(id, true), { refuseSessionApproval: true })
      await openSessionAwaitingApproval(page, worktree, id)

      await expect(approvalPrompt(page)).toContainText("git push")
      await expect(page.locator(dom.approvalSessionScope)).toHaveText(en["approvals.session.scope.command"])
      await expect(approvalButtons(page)).toHaveText([
        kit["kit.permit.deny"],
        kit["kit.permit.denyWhy"],
        en["approvals.session.allow"],
        kit["kit.permit.once"],
      ])

      await approvalButtons(page).filter({ hasText: en["approvals.session.allow"] }).click()
      await expect(approvalButtons(page)).toHaveText([
        kit["kit.permit.deny"],
        kit["kit.permit.denyWhy"],
        kit["kit.permit.once"],
      ])
      await expect(approvalPrompt(page)).toContainText("git push")
      await expect(page.locator(dom.approvalSessionScope)).toHaveCount(0)
      await expect(page.locator(dom.notice)).toHaveCount(0)

      await approvalButtons(page).filter({ hasText: kit["kit.permit.once"] }).click()
      await expect
        .poll(() => sent(log, "POST", "/decision").map((entry) => entry.body))
        .toEqual([{ decision: "allow_always" }, { decision: "allow_once" }])
    })
  })

  test("a policy that asks every time offers only once or deny, with no notice", async ({ page, engine, worktree }) => {
    await withSession(engine, uniqueLabel("e2e ask every time"), async ({ id }) => {
      await offerApproval(page, sessionApproval(id, false), { refuseSessionApproval: false })
      await openSessionAwaitingApproval(page, worktree, id)
      await expect(approvalPrompt(page)).toContainText("git push")
      await expect(approvalButtons(page)).toHaveText([
        kit["kit.permit.deny"],
        kit["kit.permit.denyWhy"],
        kit["kit.permit.once"],
      ])
      await expect(page.locator(dom.approvalSessionScope)).toHaveCount(0)
      await expect(page.locator(dom.notice)).toHaveCount(0)
    })
  })
})

test.describe("organisation blocks", () => {
  test("a turn the organisation's policy ended shows a calm notice that names only the kind of action", async ({
    page,
    engine,
    openSession,
  }) => {
    await withSession(engine, uniqueLabel("e2e policy blocked"), async ({ id }) => {
      await serveTranscript(page, id, policyStoppedTurn(id))
      await openSession(id)
      const notice = page.locator(dom.policyBlockNotice)
      await expect(notice.locator(dom.policyBlockText)).toHaveText(
        fill(en["policy.block.stopped"], { action: en["policy.action.file_delete"] }),
      )
      await expect(notice).toHaveAttribute("role", "status")
      await expect(notice).not.toContainText("rm -rf")
      await expect(composer(page)).toBeVisible()
    })
  })

  test("the latest stopped turn offers Retry then Continue without it, and Continue asks the agent to go on", async ({
    page,
    engine,
    openSession,
  }) => {
    await offerTestModels(page)
    await withSession(engine, uniqueLabel("e2e policy blocked continue"), async ({ id }) => {
      await serveTranscript(page, id, policyStoppedTurn(id))
      const log = await acceptTurns(page, id)
      await openSession(id)

      const notice = page.locator(dom.policyBlockNotice)
      await expect(notice.getByRole("button")).toHaveText([en["policy.hold.retry"], en["policy.hold.continue"]])
      await notice.locator(dom.policyContinue).click()
      await expect.poll(() => sent(log, "POST", "/turns").length).toBe(1)
      expect(sent(log, "POST", "/policy-hold/acknowledgement")).toHaveLength(0)
      expect(sent(log, "POST", "/turns")[0]?.body).toMatchObject({
        agent: "build",
        blocks: [{ type: "text", text: "Continue without that action." }],
      })
    })
  })

  test("a session on hold keeps the draft, refuses to send, and Continue acknowledges it first", async ({
    page,
    engine,
    openSession,
  }) => {
    await offerTestModels(page)
    await withSession(engine, uniqueLabel("e2e policy hold continue"), async (session) => {
      const full = (await engine.getSession({ sessionId: session.id })).data?.data
      if (!full) throw new Error("the engine did not return the session")
      const log = await holdTurns(page, full)
      await openSession(session.id)
      await submitComposer(page, "carry on")

      const hold = policyHold(page)
      await expect(hold).toContainText(en["policy.hold.title"])
      await expect(hold).toContainText(fill(en["policy.hold.body"], { action: en["policy.action.file_delete"] }))
      await expect(hold.getByRole("button")).toHaveText([en["policy.hold.retry"], en["policy.hold.continue"]])
      await expect(composer(page)).toBeVisible()

      await submitComposer(page, "one more thing")
      await expect(page.locator(dom.notice).filter({ hasText: en["policy.hold.sendBlocked"] })).toBeVisible()
      await expect(composer(page)).toContainText("one more thing")
      expect(sent(log, "POST", "/turns")).toHaveLength(1)

      await page.locator(dom.policyContinue).click()
      await expect(hold).toHaveCount(0)
      await expect.poll(() => sent(log, "POST", "/turns").length).toBe(2)
      expect(sent(log, "POST", "/policy-hold/acknowledgement")).toHaveLength(1)
      expect(sent(log, "POST", "/turns")[1]?.body).toMatchObject({
        blocks: [{ type: "text", text: "Continue without that action." }],
      })
    })
  })

  test("Retry acknowledges the hold and asks the agent to try again", async ({ page, engine, openSession }) => {
    await offerTestModels(page)
    await withSession(engine, uniqueLabel("e2e policy hold retry"), async (session) => {
      const full = (await engine.getSession({ sessionId: session.id })).data?.data
      if (!full) throw new Error("the engine did not return the session")
      await serveTranscript(page, session.id, policyStoppedTurn(session.id))
      const log = await holdTurns(page, full)
      await openSession(session.id)
      await submitComposer(page, "carry on")
      await expect(policyHold(page)).toBeVisible()

      await policyHold(page).locator(dom.policyRetry).click()
      await expect(policyHold(page)).toHaveCount(0)
      await expect.poll(() => sent(log, "POST", "/turns").length).toBe(2)
      expect(sent(log, "POST", "/policy-hold/acknowledgement")).toHaveLength(1)
      expect(sent(log, "POST", "/turns")[1]?.body).toMatchObject({
        blocks: [{ type: "text", text: "Try that again." }],
      })
    })
  })
})

test.describe("elevated execution", () => {
  test("an elevated engine the organisation refuses shows the banner and offers no Retry", async ({
    page,
    engine,
    openSession,
  }) => {
    await offerTestModels(page)
    await reportExecution(page, engine, elevatedStatus("refuse"))
    await withSession(engine, uniqueLabel("e2e elevated refuse"), async ({ id }) => {
      await serveTranscript(page, id, policyStoppedTurn(id, "elevated_execution"))
      const log = await acceptTurns(page, id)
      await openSession(id)

      const banner = page.locator(dom.elevatedBanner)
      await expect(banner).toHaveAttribute("role", "status")
      await expect(banner).toContainText(en["policy.elevated.title"])
      await expect(banner).toContainText(en["policy.elevated.refuse"])
      await expect(banner.getByRole("button")).toHaveCount(0)

      const notice = page.locator(dom.policyBlockNotice)
      await expect(notice.locator(dom.policyBlockText)).toHaveText(
        fill(en["policy.block.stopped"], { action: en["policy.action.elevated_execution"] }),
      )
      await expect(notice.getByRole("button")).toHaveText([en["policy.hold.continue"]])
      await notice.locator(dom.policyContinue).click()
      await expect.poll(() => sent(log, "POST", "/turns").length).toBe(1)
      expect(sent(log, "POST", "/turns")[0]?.body).toMatchObject({
        blocks: [{ type: "text", text: "Continue without that action." }],
      })
    })
  })

  test("an elevated engine the organisation allows with approval says every tool call asks first", async ({
    page,
    engine,
    openSession,
  }) => {
    await reportExecution(page, engine, elevatedStatus("approve"))
    await withSession(engine, uniqueLabel("e2e elevated approve"), async ({ id }) => {
      await openSession(id)
      await expect(page.locator(dom.elevatedBanner)).toContainText(en["policy.elevated.approve"])
    })
  })

  test("an engine that is not elevated shows no banner", async ({ page, engine, openSession }) => {
    await reportExecution(page, engine, { elevated: false, kinds: [], effective: "refuse" })
    await withSession(engine, uniqueLabel("e2e not elevated"), async ({ id }) => {
      await openSession(id)
      await expect(composer(page)).toBeVisible()
      await expect(page.locator(dom.elevatedBanner)).toHaveCount(0)
    })
  })
})

test.describe("background processes", () => {
  test("lists the session's processes and stops one after confirmation", async ({ page, engine, openSession }) => {
    await withSession(engine, uniqueLabel("e2e background processes"), async ({ id }) => {
      const log = await serveBackgroundProcesses(page, id)
      await openSession(id)

      const list = backgroundProcesses(page)
      await expect(list).toContainText(en["background.title"])
      await page.locator(dom.backgroundToggle).click()
      const item = page.locator(dom.backgroundItem)
      await expect(item).toHaveCount(1)
      await expect(item).toContainText("Start the dev server")
      await expect(item).toContainText("Started ")

      await item.locator(dom.backgroundStop).click()
      const dialog = page.getByRole("dialog").filter({ hasText: en["background.stop.heading"] })
      await expect(dialog).toContainText("Start the dev server")
      await dialog.locator(dom.confirmStopProcess).click()

      await expect.poll(() => sent(log, "DELETE", "/background-processes/bp_3f9a1c2d4e5b6a70").length).toBe(1)
      await expect(list).toHaveCount(0)
    })
  })

  test("shows nothing when the session has no background processes", async ({ engine, openSession, page }) => {
    await withSession(engine, uniqueLabel("e2e no background processes"), async ({ id }) => {
      await openSession(id)
      await expect(composer(page)).toBeVisible()
      await expect(backgroundProcesses(page)).toHaveCount(0)
    })
  })
})

test.describe("update required", () => {
  test("an engine too old for the organisation's policy shows a blocking message with no retry", async ({
    page,
    engine,
    openSession,
  }) => {
    await offerTestModels(page)
    await withSession(engine, uniqueLabel("e2e update required"), async ({ id }) => {
      await refuseTurnsForUpdate(page, id)
      await openSession(id)
      await submitComposer(page, "hello")
      const card = page.locator(dom.updateRequired)
      await expect(card).toContainText(
        "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.",
      )
      await expect(card.getByRole("button")).toHaveCount(0)
      await expect(page.locator(dom.composer)).toHaveCount(0)
      await expect(page.locator(dom.notice)).toHaveCount(0)
    })
  })
})

for (const scheme of SCHEMES) {
  test.describe(`policy screens in ${scheme}`, () => {
    test.beforeEach(async ({ page }) => {
      await useScheme(page, scheme)
      await offerTestModels(page)
    })

    test(`render the approval and block states in ${scheme}`, async ({ page, engine, worktree }) => {
      await withSession(engine, uniqueLabel(`e2e policy screens ${scheme}`), async ({ id }) => {
        await serveTranscript(page, id, policyStoppedTurn(id))
        await offerApproval(page, sessionApproval(id, true), { refuseSessionApproval: false })
        await openSessionAwaitingApproval(page, worktree, id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(approvalPrompt(page)).toBeVisible()
        await expect(page.locator(dom.policyBlockNotice)).toBeVisible()
        await captureScreen(page, "approval-and-block", scheme)
      })
    })

    test(`render the hold and background states in ${scheme}`, async ({ page, engine, openSession }) => {
      await withSession(engine, uniqueLabel(`e2e policy hold screen ${scheme}`), async (session) => {
        const full = (await engine.getSession({ sessionId: session.id })).data?.data
        if (!full) throw new Error("the engine did not return the session")
        await serveTranscript(page, session.id, policyStoppedTurn(session.id))
        await serveBackgroundProcesses(page, session.id)
        await openSession(session.id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await page.locator(dom.backgroundToggle).click()
        await expect(page.locator(dom.backgroundItem)).toBeVisible()
        await captureScreen(page, "background-processes", scheme)

        await holdTurns(page, full)
        await submitComposer(page, "carry on")
        await expect(policyHold(page)).toBeVisible()
        await captureScreen(page, "policy-hold", scheme)
      })
    })

    test(`render the elevated banner in ${scheme}`, async ({ page, engine, openSession }) => {
      await reportExecution(page, engine, elevatedStatus("refuse"))
      await withSession(engine, uniqueLabel(`e2e elevated screen ${scheme}`), async ({ id }) => {
        await serveTranscript(page, id, policyStoppedTurn(id, "elevated_execution"))
        await openSession(id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(page.locator(dom.elevatedBanner)).toBeVisible()
        await expect(page.locator(dom.policyBlockNotice)).toBeVisible()
        await captureScreen(page, "elevated-refuse", scheme)
      })
    })

    test(`render the elevated banner allowed with approval in ${scheme}`, async ({ page, engine, openSession }) => {
      await reportExecution(page, engine, elevatedStatus("approve"))
      await withSession(engine, uniqueLabel(`e2e elevated approve screen ${scheme}`), async ({ id }) => {
        await openSession(id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await expect(page.locator(dom.elevatedBanner)).toBeVisible()
        await expect(page.getByRole("status").filter({ hasText: en["shared.state.loading"] })).toHaveCount(0)
        await captureScreen(page, "elevated-approve", scheme)
      })
    })

    test(`render the update required state in ${scheme}`, async ({ page, engine, openSession }) => {
      await withSession(engine, uniqueLabel(`e2e update screen ${scheme}`), async ({ id }) => {
        await refuseTurnsForUpdate(page, id)
        await openSession(id)
        await expect(documentRoot(page)).toHaveAttribute("data-color-scheme", scheme)
        await submitComposer(page, "hello")
        await expect(page.locator(dom.updateRequired)).toBeVisible()
        await captureScreen(page, "update-required", scheme)
      })
    })
  })
}
