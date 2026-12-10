import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { composer, sendButton, submitComposer, typeIntoComposer, workingFolder } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import type { EngineClient } from "../../support/engine"
import { sessionIdFromUrl } from "../../support/routes"
import { holdProjectFolder } from "../../support/session-load"
import { deleteSession, sessionReplyText } from "../../support/sessions"
import { en } from "../../support/ui-strings"

const REPLY_TIMEOUT = 90_000
const SESSION_ROUTE = /\/session\/[^/?#]+/
const NEW_CHAT_ROUTE = /\/session\/?(?:[?#]|$)/

const uniqueMarker = () => `E2E_OK_${Date.now()}`

function recordPageErrors(page: Page) {
  const seen = { messages: [] as readonly string[] }
  const record = (error: Error) => {
    seen.messages = [...seen.messages, error.message]
  }
  page.on("pageerror", record)
  return {
    stop: () => page.off("pageerror", record),
    messages: () => seen.messages,
  }
}

async function expectReply(page: Page, engine: EngineClient, marker: string) {
  await expect(page).toHaveURL(SESSION_ROUTE, { timeout: 30_000 })
  const sessionId = sessionIdFromUrl(page.url())
  if (!sessionId) throw new Error(`No session id in ${page.url()}`)
  try {
    await expect.poll(() => sessionReplyText(engine, sessionId), { timeout: REPLY_TIMEOUT }).toContain(marker)
    const reply = page.locator(dom.turnSummary).filter({ hasText: marker }).first()
    await expect(reply).toBeVisible({ timeout: REPLY_TIMEOUT })
  } finally {
    await deleteSession(engine, sessionId)
  }
}

test("a sent prompt gets an assistant reply", async ({ page, engine, openSession }) => {
  test.setTimeout(120_000)
  const errors = recordPageErrors(page)

  await openSession()
  const marker = uniqueMarker()
  try {
    await submitComposer(page, `Reply with exactly: ${marker}`)
    await expectReply(page, engine, marker)
  } finally {
    errors.stop()
  }

  expect(errors.messages(), `Page error(s):\n${errors.messages().join("\n")}`).toEqual([])
})

test("Enter while the folder is still opening keeps the draft, then sends to that folder", async ({
  page,
  engine,
  worktree,
  openSession,
}) => {
  test.setTimeout(120_000)
  const errors = recordPageErrors(page)
  const folder = await holdProjectFolder(page)
  const folderName = worktree.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? worktree
  const marker = uniqueMarker()
  const prompt = `Reply with exactly: ${marker}`

  try {
    await openSession()
    await expect(workingFolder(page)).toHaveAttribute("data-state", "resolving")
    await expect(workingFolder(page)).toContainText(en["compose.folder.resolving"])
    await expect(workingFolder(page)).not.toContainText(en["compose.folder.none"])

    await typeIntoComposer(page, prompt)
    await page.keyboard.press("Enter")

    await expect(page.locator(dom.notice).filter({ hasText: en["compose.wait.folder.title"] })).toBeVisible()
    await expect(page.locator(dom.sendBlocked)).toHaveText(en["compose.wait.folder"])
    await expect(sendButton(page)).toBeDisabled()
    await expect(composer(page)).toContainText(prompt)
    await expect(page).toHaveURL(NEW_CHAT_ROUTE)

    folder.release()

    await expect(workingFolder(page)).toHaveAttribute("data-state", "resolved")
    await expect(workingFolder(page)).toContainText(folderName)
    await expect(page.locator(dom.sendBlocked)).toHaveText("")
    await expect(composer(page)).toContainText(prompt)
    await expect(sendButton(page)).toBeEnabled()

    await composer(page).click()
    await page.keyboard.press("Enter")
    await expectReply(page, engine, marker)
  } finally {
    folder.release()
    errors.stop()
  }

  expect(errors.messages(), `Page error(s):\n${errors.messages().join("\n")}`).toEqual([])
})
