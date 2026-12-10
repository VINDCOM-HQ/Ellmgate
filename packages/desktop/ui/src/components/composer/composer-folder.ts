import { createMemo, type Accessor } from "solid-js"
import type { SendBlock } from "@/context/send-gate"
import { useConversations } from "@/context/conversation/conversation-store"
import { workspaceLabel } from "./composer-rules"

export type ComposerSendBlock = SendBlock | "folder_resolving"

export function newSessionWorktree(input: {
  choice: string
  directory: string | undefined
  root: string | undefined
}): string {
  if (input.choice === "create") return "create"
  const directory = input.directory ?? ""
  if (directory === "" || input.root === undefined) return "main"
  return directory !== input.root ? directory : "main"
}

export function composerSendBlock(input: {
  model: SendBlock | undefined
  folderResolved: boolean
  newChat: boolean
}): ComposerSendBlock | undefined {
  if (input.model) return input.model
  return input.newChat && !input.folderResolved ? "folder_resolving" : undefined
}

export function createComposerFolder(input: {
  workspacePath: Accessor<string | undefined>
  homePath: Accessor<string | undefined>
  projectRoot: Accessor<string | undefined>
}) {
  const label = createMemo(() => workspaceLabel(input.workspacePath(), input.homePath()))
  const resolved = createMemo(() => !label().resolving)
  const worktreeFor = (choice: string) =>
    newSessionWorktree({ choice, directory: input.workspacePath(), root: input.projectRoot() })
  return { label, resolved, worktreeFor }
}

export function useComposerFolder() {
  const chats = useConversations()
  return createComposerFolder({
    workspacePath: () => chats.data.path.workspacePath,
    homePath: () => chats.data.path.homePath,
    projectRoot: () => chats.project?.worktreePath,
  })
}
