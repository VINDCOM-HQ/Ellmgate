import type { Locator, Page } from "@playwright/test"
import { dom } from "../support/dom-hooks"
import { STORAGE_KEYS, seedBeforeLoad, seedWorkspaceState } from "../support/browser-storage"
import { browserEngineUrl } from "../support/engine"
import { sessionRoute } from "../support/routes"

export type Scheme = "light" | "dark"

export const SCREEN_FOLDER = "e2e/test-results/policy-screens"

export async function useScheme(page: Page, scheme: Scheme): Promise<void> {
  await seedBeforeLoad(page, STORAGE_KEYS.appearance, { theme: `dusk-${scheme}`, light: "dusk-light", dark: "dusk-dark" })
}

export function documentRoot(page: Page): Locator {
  return page.locator(":root")
}

export async function openSessionAwaitingApproval(page: Page, worktree: string, sessionId: string): Promise<void> {
  await seedWorkspaceState(page, { directories: [worktree], origins: ["local", browserEngineUrl] })
  await page.goto(sessionRoute(worktree, sessionId))
  await page.locator(dom.permissionFrame).waitFor()
}

export function approvalPrompt(page: Page): Locator {
  return page.locator(dom.permissionFrame)
}

export function approvalButtons(page: Page): Locator {
  return page.locator(`${dom.approvalActions} button`)
}

export function policyHold(page: Page): Locator {
  return page.locator(dom.policyHold)
}

export function backgroundProcesses(page: Page): Locator {
  return page.locator(dom.backgroundProcesses)
}

export async function captureScreen(page: Page, name: string, scheme: Scheme): Promise<void> {
  await page.screenshot({ path: `${SCREEN_FOLDER}/${name}-${scheme}.png`, animations: "disabled", caret: "hide" })
}
