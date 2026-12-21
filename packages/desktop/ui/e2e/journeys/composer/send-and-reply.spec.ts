import type { Page } from "@playwright/test"
import { normalize } from "node:path"
import { test, expect } from "../../support/harness"
import { composer, sendButton, submitComposer, typeIntoComposer, workingFolder } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import { engineClient, homeFolder, type EngineClient, workspaceSlug } from "../../support/engine"
import { directoryFromSlug, projectSlugFromUrl, sessionIdFromUrl, sessionUrlPattern } from "../../support/routes"
import { answers, holdProjectFolder } from "../../support/session-load"
import { projectRow, showProjectList } from "../../pages/projects"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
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

for (const origin of ["Chats", "Projects"] as const) {
  test(`the first prompt from ${origin} stays visible through a stale transcript response`, async ({ page, inScratchProject }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1400, height: 880 })
    await inScratchProject(async ({ root }) => {
      await showProjectList(page)
      if (origin === "Chats") await page.getByRole("button", { name: origin, exact: true }).first().click()
      const directory = origin === "Chats" ? await homeFolder() : root
      await page.getByRole("button", { name: "New chat", exact: true }).click()
      await expect(page).toHaveURL(NEW_CHAT_ROUTE)
      await expect.poll(() => normalize(directoryFromSlug(projectSlugFromUrl(page.url()) ?? ""))).toBe(normalize(directory))
      await expect(page.locator(dom.promptDock)).toHaveAttribute("data-empty", "")
      await page.evaluate((selector) => {
        let last = ""
        const states: string[] = []
        const sample = () => {
          const dock = document.querySelector(selector)
          if (!dock) return
          const next = dock.hasAttribute("data-empty") ? "welcome" : "conversation"
          if (last === next) return
          last = next
          states.push(next)
          document.body.dataset.testChatViews = states.join(",")
        }
        sample()
        const observer = new MutationObserver(sample)
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-empty"] })
      }, dom.promptDock)

      const historyGate = Promise.withResolvers<void>()
      const turnGate = Promise.withResolvers<void>()
      const historyStarted = Promise.withResolvers<void>()
      const transcript = /\/api\/v1\/sessions\/[^/]+\/messages(?:\?|$)/
      const turn = /\/api\/v1\/sessions\/[^/]+\/turns(?:\?|$)/
      await page.route(transcript, async (route) => {
        if (route.request().method() !== "GET") return route.fallback()
        historyStarted.resolve()
        await historyGate.promise
        await route.fulfill({ json: { data: [] } })
      })
      await page.route(turn, async (route) => {
        if (route.request().method() === "POST") await turnGate.promise
        await route.fallback()
      })
      const client = engineClient(directory)
      const marker = uniqueMarker()
      const prompt = `Reply with exactly: ${marker}`
      let id: string | undefined
      try {
        await submitComposer(page, prompt)
        await expect(page).toHaveURL(SESSION_ROUTE)
        id = sessionIdFromUrl(page.url())
        await historyStarted.promise
        const firstPrompt = page.getByRole("log").getByText(prompt, { exact: true })
        await expect(firstPrompt).toBeVisible()
        const received = page.waitForResponse((response) => transcript.test(response.url()) && response.ok())
        historyGate.resolve()
        await received
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        await expect(firstPrompt).toBeVisible()
        await expect(page.locator("body")).toHaveAttribute("data-test-chat-views", "welcome,conversation")

        turnGate.resolve()
        await expect(page.locator(dom.turnSummary).filter({ hasText: marker }).first()).toBeVisible({ timeout: REPLY_TIMEOUT })
        await expect(page.locator("body")).toHaveAttribute("data-test-chat-views", "welcome,conversation")
      } finally {
        historyGate.resolve()
        turnGate.resolve()
        await page.unroute(transcript)
        await page.unroute(turn)
        if (id) await deleteSession(client, id)
      }
    })
  })
}


test("a delayed first send stays in its original project after switching", async ({ page, inScratchProject }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1400, height: 880 })
  const other = await createTestProject()
  try {
    await inScratchProject(async ({ root }) => {
      await showProjectList(page)
      const gate = Promise.withResolvers<void>()
      const waiting = Promise.withResolvers<void>()
      const sessionsPath = "/api/v1/sessions"
      const url = "**" + sessionsPath
      await page.route(url, async (route) => {
        if (route.request().method() === "POST") {
          waiting.resolve()
          await gate.promise
        }
        await route.fallback()
      })
      const origin = engineClient(root)
      const first = "Reply with exactly: ORIGINAL_PROJECT"
      const draft = "The unsent draft in the second project"
      let id: string | undefined
      try {
        await submitComposer(page, first)
        await waiting.promise
        await projectRow(page, workspaceSlug(other)).getByRole("button").first().click()
        await expect(page).toHaveURL(sessionUrlPattern(workspaceSlug(other)))
        await typeIntoComposer(page, draft)
        const created = page.waitForResponse((response) => {
          return answers(response.url(), sessionsPath) && response.request().method() === "POST" && response.ok()
        })
        gate.resolve()
        const { data } = await (await created).json()
        const opened: unknown = data?.id
        if (typeof opened !== "string") throw new Error("The new chat did not return an ID")
        id = opened
        await expect.poll(() => sessionReplyText(origin, opened), { timeout: REPLY_TIMEOUT }).toContain("ORIGINAL_PROJECT")
        await expect(page).toHaveURL(sessionUrlPattern(workspaceSlug(other)))
        await expect(composer(page)).toContainText(draft)
      } finally {
        gate.resolve()
        await page.unroute(url)
        if (id) await deleteSession(origin, id)
      }
    }, { extra: [other] })
  } finally {
    await cleanupTestProject(other)
  }
})
