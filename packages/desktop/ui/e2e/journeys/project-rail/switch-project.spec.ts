import { test, expect } from "../../support/harness"
import { projectRow, showProjectList } from "../../pages/projects"
import { sessionIdFromUrl, sessionUrlPattern } from "../../support/routes"
import { answers, sessionMessagesPath } from "../../support/session-load"
import { dom } from "../../support/dom-hooks"
import { seedUserMessage, withSession } from "../../support/sessions"
import { basename } from "node:path"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { engineClient, workspaceSlug } from "../../support/engine"

test("the project list switches between two open projects", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 800 })
  const secondDirectory = await createTestProject()

  try {
    await inScratchProject(
      async ({ routeSlug }) => {
        await showProjectList(page)

        for (const target of [workspaceSlug(secondDirectory), routeSlug]) {
          const row = projectRow(page, target)
          await expect(row).toBeVisible()
          await row.getByRole("button").first().click()
          await expect(page).toHaveURL(sessionUrlPattern(target))
        }
      },
      { extra: [secondDirectory] },
    )
  } finally {
    await cleanupTestProject(secondDirectory)
  }
})

test("opening and collapsing project chats keeps all project rows in order", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const second = await createTestProject()
  const third = await createTestProject()

  try {
    await inScratchProject(async ({ routeSlug }) => {
      const secondSlug = workspaceSlug(second)
      const thirdSlug = workspaceSlug(third)
      await withSession(engineClient(second), "Second project notes", async (chat) => {
        const rows = page.locator(dom.navRail).locator(dom.projectRows)
        const order = () => rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-project")))
        const selected = projectRow(page, secondSlug)
        const toggle = selected.getByRole("button").first()
        const projectChats = selected.getByRole("region", { name: basename(second), exact: true })
        await showProjectList(page)
        await expect.poll(order).toEqual(expect.arrayContaining([routeSlug, secondSlug, thirdSlug]))
        const before = await order()

        await toggle.click()
        await expect(page).toHaveURL(sessionUrlPattern(secondSlug))
        await expect(toggle).toHaveAttribute("aria-expanded", "true")
        await expect(projectChats.getByRole("link", { name: chat.title })).toBeVisible()
        await expect.poll(order).toEqual(before)

        await toggle.press("Enter")
        await expect(toggle).toHaveAttribute("aria-expanded", "false")
        await expect(projectChats).toHaveCount(0)
        await expect(page).toHaveURL(sessionUrlPattern(secondSlug))
        await expect(toggle).toBeFocused()
        await expect.poll(order).toEqual(before)

        await toggle.press("Space")
        await expect(projectChats.getByRole("link", { name: chat.title })).toBeVisible()
        await projectRow(page, thirdSlug).getByRole("button").first().click()
        await expect(page).toHaveURL(sessionUrlPattern(thirdSlug))
        await expect(projectChats).toHaveCount(0)
        await expect.poll(order).toEqual(before)
      })
    }, { extra: [second, third] })
  } finally {
    await cleanupTestProject(second)
    await cleanupTestProject(third)
  }
})

test("switching away from a loading chat keeps the final project's transcript visible", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const secondDirectory = await createTestProject()
  const secondSlug = workspaceSlug(secondDirectory)

  try {
    await inScratchProject(async ({ root, routeSlug }) => {
      const first = engineClient(root)
      const second = engineClient(secondDirectory)
      await withSession(first, "Slow project chat", async (slow) => {
        await withSession(second, "Current project chat", async (current) => {
          await seedUserMessage(first, slow.id, "This transcript belongs to the first project.")
          await seedUserMessage(second, current.id, "This transcript belongs to the second project.")
          const release = Promise.withResolvers<void>()
          const requested = Promise.withResolvers<void>()
          const path = "**" + sessionMessagesPath(slow.id) + "*"
          await page.route(path, async (route) => {
            requested.resolve()
            await release.promise
            await route.fallback()
          })
          const region = (directory: string) => page.getByRole("region", { name: basename(directory), exact: true })
          const open = (slug: string) => projectRow(page, slug).getByRole("button").first().click()
          try {
            await showProjectList(page)
            await region(root).getByRole("link", { name: slow.title }).click()
            await requested.promise
            await open(secondSlug)
            await region(secondDirectory).getByRole("link", { name: current.title }).click()
            await open(routeSlug)
            await open(secondSlug)
            await expect.poll(() => sessionIdFromUrl(page.url())).toBe(current.id)

            const transcript = page.getByRole("log")
            await expect(transcript).toContainText("This transcript belongs to the second project.")
            const finished = page.waitForResponse((response) => answers(response.url(), sessionMessagesPath(slow.id)))
            release.resolve()
            expect((await finished).ok()).toBe(true)
            await expect(transcript).not.toContainText("This transcript belongs to the first project.")
            await expect(region(secondDirectory).getByRole("link", { name: current.title })).toHaveAttribute("aria-current", "page")
          } finally {
            release.resolve()
            await page.unroute(path)
          }
        })
      })
    }, { extra: [secondDirectory] })
  } finally {
    await cleanupTestProject(secondDirectory)
  }
})
