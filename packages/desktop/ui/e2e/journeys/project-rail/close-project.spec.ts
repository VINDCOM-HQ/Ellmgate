import type { Page } from "@playwright/test"
import { timestampOf } from "@ellmgate-ai/sdk"
import { basename } from "node:path"
import { stat } from "node:fs/promises"
import { test, expect, type InScratchProject } from "../../support/harness"
import { openSidebar } from "../../pages/sidebar"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { engineClient, workspaceSlug } from "../../support/engine"
import { openProjectMenu, projectRow } from "../../pages/projects"
import { sessionSnapshot, withSession } from "../../support/sessions"

async function withSecondProject(
  page: Page,
  inScratchProject: InScratchProject,
  run: (second: { directory: string; slug: string }) => Promise<void>,
) {
  await page.setViewportSize({ width: 1400, height: 800 })
  const directory = await createTestProject()
  try {
    await inScratchProject(
      async () => {
        await openSidebar(page)
        await page
          .getByRole("button", { name: /^projects$/i })
          .first()
          .click()
        await run({ directory, slug: workspaceSlug(directory) })
      },
      { extra: [directory] },
    )
  } finally {
    await cleanupTestProject(directory)
  }
}

test.describe("removing projects from the list", () => {
  test("the project row keeps archived chats safe and removal is explicit", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const client = engineClient(second.directory)
      await withSession(client, "Archived planning", async (session) => {
        await client.updateSession({
          sessionId: session.id,
          updateSessionRequest: { archivedAt: timestampOf(Date.now()) },
        })
        const row = projectRow(page, second.slug)
        await row.getByRole("button").first().click()
        const project = page.getByRole("region", { name: basename(second.directory), exact: true })
        await project.getByRole("button", { name: "Archived", exact: true }).click()
        await expect(project.getByRole("link", { name: session.title })).toBeVisible()

        await row.hover()
        await expect(row.getByRole("button", { name: /remove from list/i })).toHaveCount(0)
        const menu = await openProjectMenu(page, second.slug)
        await menu.getByRole("menuitem", { name: /remove from list/i }).click()
        await expect(row).toHaveCount(0)
        await expect.poll(async () => (await sessionSnapshot(client, session.id))?.archivedAt).toBeDefined()
        expect((await stat(second.directory)).isDirectory()).toBe(true)
      })
    })
  })

  test("removing an inactive project keeps the current chat open", async ({ page, inScratchProject }) => {
    await withSecondProject(page, inScratchProject, async (second) => {
      const row = projectRow(page, second.slug)
      await expect(row).toBeVisible()
      const current = page.url()
      const menu = await openProjectMenu(page, second.slug)
      await menu.getByRole("menuitem", { name: /remove from list/i }).click()
      await expect(page).toHaveURL(current)
      await expect(row).toHaveCount(0)
    })
  })
})
