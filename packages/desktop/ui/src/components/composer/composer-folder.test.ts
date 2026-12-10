import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { composerSendBlock, createComposerFolder, newSessionWorktree } from "./composer-folder"

function delayedFolder(initial: { workspacePath: string; projectRoot: string | undefined }) {
  return createRoot((dispose) => {
    const [workspacePath, setWorkspacePath] = createSignal(initial.workspacePath)
    const [projectRoot, setProjectRoot] = createSignal(initial.projectRoot)
    const folder = createComposerFolder({
      workspacePath,
      homePath: () => "/home/me",
      projectRoot,
    })
    return { folder, setWorkspacePath, setProjectRoot, dispose }
  })
}

describe("createComposerFolder while the folder is still resolving", () => {
  test("shows a resolving folder, not Chat only, and blocks sending until the folder arrives", () => {
    const h = delayedFolder({ workspacePath: "", projectRoot: "/repo" })

    expect(h.folder.label().resolving).toBe(true)
    expect(h.folder.label().chatOnly).toBe(false)
    expect(h.folder.resolved()).toBe(false)
    expect(composerSendBlock({ model: undefined, folderResolved: h.folder.resolved(), newChat: true })).toBe(
      "folder_resolving",
    )

    h.setWorkspacePath("/repo")

    expect(h.folder.label()).toEqual({ path: "/repo", chatOnly: false, resolving: false, name: "repo" })
    expect(h.folder.resolved()).toBe(true)
    expect(composerSendBlock({ model: undefined, folderResolved: h.folder.resolved(), newChat: true })).toBeUndefined()
    h.dispose()
  })

  test("a new chat started before the folder resolves targets the project, never an empty folder", () => {
    const h = delayedFolder({ workspacePath: "", projectRoot: "/repo" })

    expect(h.folder.worktreeFor("main")).toBe("main")

    h.setWorkspacePath("/repo")
    expect(h.folder.worktreeFor("main")).toBe("main")
    h.dispose()
  })

  test("the folder resolving to the home folder reads as Chat only and lets the prompt go", () => {
    const h = delayedFolder({ workspacePath: "", projectRoot: undefined })

    h.setWorkspacePath("/home/me")

    expect(h.folder.label().chatOnly).toBe(true)
    expect(h.folder.label().resolving).toBe(false)
    expect(composerSendBlock({ model: undefined, folderResolved: h.folder.resolved(), newChat: true })).toBeUndefined()
    h.dispose()
  })

  test("a resolved worktree folder keeps the chat in that worktree", () => {
    const h = delayedFolder({ workspacePath: "/repo-wt", projectRoot: "/repo" })

    expect(h.folder.worktreeFor("main")).toBe("/repo-wt")
    expect(h.folder.worktreeFor("create")).toBe("create")
    h.dispose()
  })
})

describe("newSessionWorktree", () => {
  test("never turns an unresolved folder into an existing worktree", () => {
    expect(newSessionWorktree({ choice: "main", directory: "", root: "/repo" })).toBe("main")
    expect(newSessionWorktree({ choice: "main", directory: undefined, root: "/repo" })).toBe("main")
  })

  test("uses the project unless the folder is another worktree of it", () => {
    expect(newSessionWorktree({ choice: "main", directory: "/repo", root: "/repo" })).toBe("main")
    expect(newSessionWorktree({ choice: "main", directory: "/repo", root: undefined })).toBe("main")
    expect(newSessionWorktree({ choice: "main", directory: "/repo-wt", root: "/repo" })).toBe("/repo-wt")
    expect(newSessionWorktree({ choice: "create", directory: "", root: "/repo" })).toBe("create")
  })
})

describe("composerSendBlock", () => {
  test("a configuration block wins over a resolving folder", () => {
    expect(composerSendBlock({ model: "config_loading", folderResolved: false, newChat: true })).toBe("config_loading")
    expect(composerSendBlock({ model: "config_pending", folderResolved: true, newChat: true })).toBe("config_pending")
    expect(composerSendBlock({ model: undefined, folderResolved: false, newChat: true })).toBe("folder_resolving")
    expect(composerSendBlock({ model: undefined, folderResolved: true, newChat: true })).toBeUndefined()
  })

  test("an existing session already has its folder, so a resolving label never holds its prompt", () => {
    expect(composerSendBlock({ model: undefined, folderResolved: false, newChat: false })).toBeUndefined()
    expect(composerSendBlock({ model: "config_loading", folderResolved: false, newChat: false })).toBe("config_loading")
  })
})
