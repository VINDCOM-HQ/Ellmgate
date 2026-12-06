import { test, expect } from "../../support/harness"
import { composer } from "../../pages/composer"
import { sessionUrlPattern } from "../../support/routes"
import { workspaceRoute } from "../../support/engine"

test("a bare project path lands on its session route", async ({ page, worktree, worktreeSlug }) => {
  await page.goto(workspaceRoute(worktree))

  await expect(page).toHaveURL(sessionUrlPattern(worktreeSlug))
  await expect(composer(page)).toBeVisible()
})
