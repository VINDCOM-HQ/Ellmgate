import type { Locator, Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { seedWorkspaceState } from "../support/browser-storage"
import { browserEngineUrl } from "../support/engine"
import { sessionRoute } from "../support/routes"
import type { Scheme } from "./policy"

export const SUB_AGENT_SCREEN_FOLDER = "e2e/test-results/sub-agent-screens"

export async function openRootSession(page: Page, worktree: string, sessionId: string, frame: string): Promise<void> {
  await seedWorkspaceState(page, { directories: [worktree], origins: ["local", browserEngineUrl] })
  await page.goto(sessionRoute(worktree, sessionId))
  await page.locator(frame).waitFor()
}

export function questionPrompt(page: Page): Locator {
  return page.locator(dom.questionFrame)
}

export function askingAgentLabel(scope: Locator): Locator {
  return scope.locator(dom.askingAgent)
}

export async function captureSubAgentScreen(page: Page, name: string, scheme: Scheme): Promise<void> {
  await page.screenshot({
    path: `${SUB_AGENT_SCREEN_FOLDER}/${name}-${scheme}.png`,
    animations: "disabled",
    caret: "hide",
  })
}
