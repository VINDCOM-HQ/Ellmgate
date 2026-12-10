import type { ComposerSendBlock } from "./composer-folder"

export { requestErrorMessage } from "@ellmgate-ai/util/request-error"

export function isBlankSubmission(input: { text: string; attachments: number; comments: number }): boolean {
  return input.text.trim().length === 0 && input.attachments === 0 && input.comments === 0
}

type NamedCommand = { name: string }

export type CustomCommandMatch<T extends NamedCommand> = {
  command: T
  typedName: string
  args: string
}

export function matchCustomCommand<T extends NamedCommand>(
  text: string,
  commands: T[],
): CustomCommandMatch<T> | undefined {
  if (!text.startsWith("/")) return undefined
  const [head, ...rest] = text.split(" ")
  const typedName = head.slice(1)
  const wanted = typedName.toLowerCase()
  const command = commands.find((candidate) => candidate.name.toLowerCase() === wanted)
  if (!command) return undefined
  return { command, typedName, args: rest.join(" ") }
}

export type WorktreeChoice = { kind: "project" } | { kind: "create" } | { kind: "existing"; directory: string }

export function worktreeChoice(selection: string | undefined): WorktreeChoice {
  if (selection === undefined || selection === "" || selection === "main") return { kind: "project" }
  if (selection === "create") return { kind: "create" }
  return { kind: "existing", directory: selection }
}

export function sendBlockNotice(reason: ComposerSendBlock) {
  if (reason === "folder_resolving") {
    return { title: "compose.wait.folder.title", description: "compose.wait.folder" } as const
  }
  if (reason === "config_loading") {
    return { title: "compose.wait.loading.title", description: "compose.wait.loading" } as const
  }
  return { title: "compose.blocked.config.title", description: "compose.wait.pending" } as const
}
