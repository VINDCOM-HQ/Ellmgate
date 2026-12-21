import type { Locator, Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { seedWorkspaceState } from "../support/browser-storage"
import { browserEngineUrl } from "../support/engine"
import { sessionRoute } from "../support/routes"
import type { Scheme } from "./policy"

export const HARNESS_SCREEN_FOLDER = process.env.ELLMGATE_E2E_SCREEN_DIR ?? "e2e/test-results/harness-screens"

export async function openConversation(page: Page, worktree: string, sessionId: string): Promise<void> {
  await seedWorkspaceState(page, { directories: [worktree], origins: ["local", browserEngineUrl] })
  await page.goto(sessionRoute(worktree, sessionId))
  await page.locator(dom.promptDock).waitFor()
}

export function subAgentTree(page: Page): Locator {
  return page.locator(dom.subAgentTree)
}

export async function expandSubAgents(page: Page): Promise<Locator> {
  await page.locator(dom.subAgentToggle).click()
  return page.locator(dom.subAgentRow)
}

export function triggerResults(page: Page): Locator {
  return page.locator(dom.triggerResult)
}

export function improvementCard(page: Page): Locator {
  return page.locator(dom.improvementProgress)
}

export async function captureHarnessScreen(page: Page, name: string, scheme: Scheme): Promise<void> {
  await page.screenshot({
    path: `${HARNESS_SCREEN_FOLDER}/${name}-${scheme}.png`,
    animations: "disabled",
    caret: "hide",
  })
}
