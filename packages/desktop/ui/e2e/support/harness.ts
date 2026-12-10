import { test as base, expect, type Page } from "@playwright/test"
import { dom } from "./dom-hooks"
import { seedWorkspaceState } from "./browser-storage"
import { cleanupTestProject, createTestProject } from "./scratch-projects"
import { sessionDataLoaded } from "./session-load"
import {
  browserEngineUrl,
  engineClient,
  reportedWorktree,
  sessionRoute,
  workspaceSlug,
  type EngineClient,
} from "./engine"

export type SessionOpener = (sessionId?: string) => Promise<void>

export type ScratchProject = {
  readonly root: string
  readonly routeSlug: string
  readonly openSession: SessionOpener
}

export type ScratchProjectOptions = { readonly extra?: readonly string[] }

export type InScratchProject = <T>(
  body: (project: ScratchProject) => Promise<T>,
  options?: ScratchProjectOptions,
) => Promise<T>

type TestScoped = {
  engine: EngineClient
  openSession: SessionOpener
  inScratchProject: InScratchProject
}

type WorkerScoped = {
  worktree: string
  worktreeSlug: string
}

const SEEDED_ORIGINS = ["local", browserEngineUrl]

async function seedAndOpen(page: Page, root: string, extra: readonly string[] = []): Promise<SessionOpener> {
  await seedWorkspaceState(page, { directories: [root, ...extra], origins: SEEDED_ORIGINS })
  return async (sessionId) => {
    const loaded = sessionDataLoaded(page, sessionId)
    await page.goto(sessionRoute(root, sessionId))
    await loaded
    await expect(page.locator(dom.composer)).toBeVisible()
  }
}

async function runInScratchProject<T>(
  page: Page,
  body: (project: ScratchProject) => Promise<T>,
  extra?: readonly string[],
) {
  const root = await createTestProject()
  try {
    const openSession = await seedAndOpen(page, root, extra)
    await openSession()
    return await body({ root, routeSlug: workspaceSlug(root), openSession })
  } finally {
    await cleanupTestProject(root)
  }
}

export const test = base.extend<TestScoped, WorkerScoped>({
  worktree: [async ({}, use) => use(await reportedWorktree()), { scope: "worker" }],
  worktreeSlug: [async ({ worktree }, use) => use(workspaceSlug(worktree)), { scope: "worker" }],
  engine: async ({ worktree }, use) => use(engineClient(worktree)),
  openSession: async ({ page, worktree }, use) => use(await seedAndOpen(page, worktree)),
  inScratchProject: async ({ page }, use) => use((body, options) => runInScratchProject(page, body, options?.extra)),
})

export { expect }
