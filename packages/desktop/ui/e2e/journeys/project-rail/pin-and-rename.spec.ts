import { basename, normalize } from "node:path"
import type { Locator, Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dialogs } from "../../pages/dialogs"
import { showProjectList } from "../../pages/projects"
import { dom, sessionRow } from "../../support/dom-hooks"
import { directoryFromSlug } from "../../support/routes"
import { engineClient } from "../../support/engine"
import { cleanupTestProject, createTestProject } from "../../support/scratch-projects"
import { sessionSnapshot, withSessions } from "../../support/sessions"

async function act(page: Page, row: Locator, name: string) {
  await row.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}

async function enterName(page: Page, field: string, name: string) {
  const dialog = dialogs(page)
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole("textbox", { name: field, exact: true })
  await input.fill(name)
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

test("pinning and renaming a project survives a restart and leaves it in the same folder", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const other = await createTestProject()
  try {
    await inScratchProject(async ({ root, openSession }) => {
      const rows = page.locator(dom.navRail).locator(dom.projectRows)
      const first = rows.filter({ hasText: basename(root) })
      await showProjectList(page)
      await expect(rows.first()).toContainText(basename(other))
      await act(page, first, "Pin")
      await expect(rows.first()).toContainText(basename(root))
      await expect(first.getByRole("img", { name: "Pinned" })).toBeVisible()
      await act(page, first, "Rename")
      await enterName(page, "Name", "Reference project")
      const renamed = rows.filter({ hasText: "Reference project" })
      await expect(renamed).toBeVisible()
      await expect.poll(async () => (await engineClient(root).getCurrentWorkspace()).data?.data.name)
        .toBe("Reference project")
      await expect(rows.filter({ hasText: basename(other) })).toHaveCount(1)

      await openSession()
      await showProjectList(page)
      await expect(rows.first()).toContainText("Reference project")
      await expect(renamed.getByRole("img", { name: "Pinned" })).toBeVisible()
      const savedSlug = await renamed.getAttribute("data-project")
      if (!savedSlug) throw new Error("Missing project directory")
      expect(normalize(directoryFromSlug(savedSlug))).toBe(normalize(root))
      await act(page, renamed, "Unpin")
      await expect(renamed.getByRole("img", { name: "Pinned" })).toHaveCount(0)
      await expect(rows.first()).toContainText(basename(other))
    }, { extra: [other] })
  } finally {
    await cleanupTestProject(other)
  }
})

test("a folder without Git keeps its project name after reloading", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  const other = await createTestProject({ git: false })
  try {
    await inScratchProject(async ({ openSession }) => {
      const rows = page.locator(dom.navRail).locator(dom.projectRows)
      await showProjectList(page)
      await act(page, rows.filter({ hasText: basename(other) }), "Rename")
      await enterName(page, "Name", "Local project")
      const renamed = rows.filter({ hasText: "Local project" })
      await expect(renamed).toBeVisible()

      await openSession()
      await showProjectList(page)
      await expect(renamed).toBeVisible()
      const slug = await renamed.getAttribute("data-project")
      if (!slug) throw new Error("Missing project directory")
      expect(normalize(directoryFromSlug(slug))).toBe(normalize(other))
    }, { extra: [other] })
  } finally {
    await cleanupTestProject(other)
  }
})

test("a pinned chat keeps its place and name across Projects, Archived and Chats", async ({ page, inScratchProject }) => {
  await page.setViewportSize({ width: 1400, height: 880 })
  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    await withSessions(client, ["Weekly planning", "Reference notes"], async ([first, second]) => {
      const project = page.getByRole("region", { name: basename(root), exact: true })
      const row = (title: string) => project.getByRole("listitem").filter({
        has: page.getByRole("link", { name: title, exact: true }),
      })
      const open = project.getByRole("button", { name: "Open", exact: true })
      const archived = project.getByRole("button", { name: "Archived", exact: true })
      await showProjectList(page)
      await expect(row(first.title)).toBeVisible()
      const bottom = await project.getByRole("listitem").last().getByRole("link").getAttribute("aria-label")
      const target = bottom === first.title ? first : second
      await act(page, row(target.title), "Pin")
      await expect(project.getByRole("listitem").first()).toContainText(target.title)
      await act(page, row(target.title), "Rename")
      await enterName(page, "Chat name", "Pinned reference")
      await expect.poll(async () => (await sessionSnapshot(client, target.id))?.title).toBe("Pinned reference")
      await expect(row("Pinned reference")).toBeVisible()

      await row("Pinned reference").getByRole("button", { name: "Archive", exact: true }).click()
      await expect(row("Pinned reference")).toHaveCount(0)
      await archived.click()
      await expect(row("Pinned reference").getByRole("img", { name: "Pinned" })).toBeVisible()
      await act(page, row("Pinned reference"), "Rename")
      await enterName(page, "Chat name", "Archived reference")
      await expect(row("Archived reference")).toBeVisible()

      await openSession()
      await showProjectList(page)
      await expect(row("Archived reference")).toHaveCount(0)
      await archived.click()
      await expect(row("Archived reference").getByRole("img", { name: "Pinned" })).toBeVisible()
      await row("Archived reference").getByRole("button", { name: "Restore", exact: true }).click()
      await open.click()
      await expect(project.getByRole("listitem").first()).toContainText("Archived reference")

      await page.getByRole("button", { name: "Chats", exact: true }).first().click()
      const chat = page.locator(sessionRow(target.id)).first()
      await expect(chat).toContainText("Archived reference")
      await expect(chat.getByRole("img", { name: "Pinned" })).toBeVisible()
      await act(page, chat, "Unpin")
      await expect(chat.getByRole("img", { name: "Pinned" })).toHaveCount(0)
    })
  })
})
