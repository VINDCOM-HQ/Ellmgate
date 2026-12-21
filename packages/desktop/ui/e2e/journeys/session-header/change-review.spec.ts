import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, test } from "../../support/harness"
import { submitComposer } from "../../pages/composer"
import { engineClient } from "../../support/engine"
import { sessionIdFromUrl } from "../../support/routes"
import { deleteSession } from "../../support/sessions"
import { CHANGE_REVIEW_PROMPT, CHANGE_REVIEW_REPLY } from "../../support/change-review"

test("shows exact additions and removals from real engine edits beside the active chat", async ({ page, inScratchProject }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1280, height: 780 })
  await inScratchProject(async ({ root, openSession }) => {
    const client = engineClient(root)
    try {
      await submitComposer(page, CHANGE_REVIEW_PROMPT)
      const changes = page.getByRole("button", { name: /^Changes\b/ })
      await expect.poll(() => sessionIdFromUrl(page.url())).toBeTruthy()
      const id = sessionIdFromUrl(page.url())
      if (!id) throw new Error("No session ID after sending the file edit prompt")

      await expect.poll(async () => {
        const requests = (await client.listApprovalRequests()).data?.data ?? []
        for (const approval of requests.filter((entry) => entry.sessionId === id && entry.permission === "edit")) {
          await client.decideApproval({ approvalId: approval.id, approvalDecision: { decision: "allow_once" } })
        }
        return readFile(join(root, "review-note.txt"), "utf8").catch(() => "")
      }, { timeout: 35_000 }).toBe("Created by the engine.\n")
      await expect(readFile(join(root, "README.md"), "utf8")).resolves.toBe("# Reviewed by the engine\n")
      await expect(page.getByRole("log").locator("p").filter({ hasText: CHANGE_REVIEW_REPLY })).toBeVisible()
      const pane = page.getByRole("complementary", { name: "Changes", exact: true })
      await expect(changes).toBeVisible()
      await expect(pane).toHaveCount(0)
      await changes.click()
      const files = pane.getByRole("list", { name: "Changed files" })
      await expect(files.getByRole("button")).toHaveCount(2)
      const readme = files.getByRole("button", { name: /README\.md/ })
      const note = files.getByRole("button", { name: /review-note\.txt/ })
      await readme.click()
      await expect(pane.locator('[data-line-type="change-deletion"]').filter({ hasText: "# e2e" }).first()).toBeVisible()
      await expect(pane.locator('[data-line-type="change-addition"]').filter({ hasText: "# Reviewed by the engine" }).first()).toBeVisible()
      await note.focus()
      await note.press("Enter")
      await expect(pane.locator('[data-line-type="change-addition"]').filter({ hasText: "Created by the engine." }).first()).toBeVisible()
      await expect(note).toHaveAttribute("aria-pressed", "true")
      const diff = pane.getByRole("region", { name: "review-note.txt", exact: true })
      await note.press("Tab")
      await expect(diff).toBeFocused()
      const listHeight = await files.evaluate((node) => node.getBoundingClientRect().height)
      const diffHeight = await diff.evaluate((node) => node.getBoundingClientRect().height)
      expect(listHeight).toBeLessThan(96)
      expect(diffHeight).toBeGreaterThan(listHeight * 3)

      await page.setViewportSize({ width: 660, height: 720 })
      await expect(diff).toBeVisible()
      expect(await pane.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(660)
      await pane.getByRole("button", { name: "Close", exact: true }).click()
      await page.setViewportSize({ width: 1280, height: 780 })
      await expect(pane).toHaveCount(0)
      await changes.click()
      await expect(note).toHaveAttribute("aria-pressed", "true")
      await openSession(id)
      await changes.click()
      await expect(readme).toBeVisible()
      await expect(note).toBeVisible()
    } finally {
      const id = sessionIdFromUrl(page.url())
      if (id) await deleteSession(client, id)
    }
  })
})
