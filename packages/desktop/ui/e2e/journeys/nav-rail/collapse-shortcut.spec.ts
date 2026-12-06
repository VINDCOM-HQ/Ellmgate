import { test } from "../../support/harness"
import { expectSidebarCollapsed, openSidebar, pressSidebarShortcut } from "../../pages/sidebar"

test("the sidebar shortcut collapses and expands the sidebar", async ({ page, openSession }) => {
  await openSession()
  await openSidebar(page)

  await pressSidebarShortcut(page)
  await expectSidebarCollapsed(page, true)

  await pressSidebarShortcut(page)
  await expectSidebarCollapsed(page, false)
})
