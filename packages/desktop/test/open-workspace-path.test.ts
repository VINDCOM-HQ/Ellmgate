import { describe, expect, it } from "bun:test"
import { createWorkspacePathOpener } from "../src/open-workspace-path"

const outsideWorkspace = "Only files inside the current workspace can be opened."
const text = {
  title: () => "Open file?",
  message: (file: string) => `Open ${file} with its default app?`,
  outsideWorkspace: () => outsideWorkspace,
}

function harness(answer: boolean) {
  const prompts: Array<{ message: string; title: string }> = []
  const opened: Array<{ path: string; workspace: string }> = []
  const openPath = createWorkspacePathOpener({
    text,
    confirm: async (message, title) => {
      prompts.push({ message, title })
      return answer
    },
    open: async (path, workspace) => {
      opened.push({ path, workspace })
      return null
    },
  })
  return { openPath, prompts, opened }
}

describe("createWorkspacePathOpener", () => {
  it("does nothing when the confirmation is declined", async () => {
    const { openPath, prompts, opened } = harness(false)
    await openPath("/work/project/run.cmd", "/work/project")
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.message).toContain("run.cmd")
    expect(prompts[0]?.message).toContain("/work/project/run.cmd")
    expect(prompts[0]?.title).toBe("Open file?")
    expect(opened).toEqual([])
  })

  it("opens the file once through the workspace command when accepted", async () => {
    const { openPath, opened } = harness(true)
    await openPath("C:\\work\\project\\notes.md", "C:\\work\\project")
    expect(opened).toEqual([{ path: "C:\\work\\project\\notes.md", workspace: "C:\\work\\project" }])
  })

  it("refuses without asking when there is no workspace", async () => {
    const { openPath, prompts, opened } = harness(true)
    await expect(openPath("/etc/hosts")).rejects.toThrow(outsideWorkspace)
    expect(prompts).toEqual([])
    expect(opened).toEqual([])
  })
})
