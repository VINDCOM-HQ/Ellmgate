import { test, expect } from "../../support/harness"
import { codeView, focusFileTab, showAllFiles, showFileTree, walkTree } from "../../pages/file-tree"

const TARGET = ["packages", "app", "src", "components", "session-fork", "branch-picker.tsx"] as const

test.skip("the file tree walks down to a source file and opens it in a tab", async ({ page, openSession }) => {
  await openSession()
  const panel = await showFileTree(page)
  await showAllFiles(panel)
  await walkTree(panel, TARGET)
  await focusFileTab(page, TARGET[TARGET.length - 1])
  await expect(codeView(page).getByText("export const BranchPickerDialog")).toBeVisible()
})
