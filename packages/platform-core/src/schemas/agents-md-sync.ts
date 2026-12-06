import z from "zod"

export namespace AgentsMdSync {
  export const Action = z.enum(["created", "replaced", "updated", "failed"])

  export type Action = z.infer<typeof Action>

  export const Failure = z.enum([
    "unsafe_target",
    "lock_failed",
    "read_failed",
    "backup_failed",
    "write_failed",
    "replace_failed",
    "state_failed",
  ])

  export type Failure = z.infer<typeof Failure>

  const FAILURE_TEXT: Readonly<Record<Failure, string>> = {
    unsafe_target: "AGENTS.md is a symlink or a folder, so it was left alone.",
    lock_failed: "Another Ellmgate process is updating it.",
    read_failed: "The existing file could not be read.",
    backup_failed: "Your existing file could not be backed up, so it was left alone.",
    write_failed: "The new file could not be written.",
    replace_failed: "The existing file could not be replaced.",
    state_failed: "Ellmgate could not record the update.",
  }

  export const Properties = z.object({
    action: Action,
    worktree: z.string().min(1),
    templateName: z.string(),
    backupPath: z.string().min(1).optional(),
    backupDir: z.string().min(1).optional(),
    reason: Failure.optional(),
  })

  export type Properties = z.infer<typeof Properties>

  export const NoticeLevel = z.enum(["info", "error"])

  export type NoticeLevel = z.infer<typeof NoticeLevel>

  export interface Notice {
    level: NoticeLevel
    title: string
    message: string
    backupDir?: string
  }

  function folderName(path: string): string {
    const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
    return parts.at(-1) ?? path
  }

  function replaced(properties: Properties): Notice {
    const backup = properties.backupPath ? ` Your previous AGENTS.md was saved to ${properties.backupPath}.` : ""
    return {
      level: "info",
      title: "AGENTS.md replaced",
      message: `Ellmgate replaced AGENTS.md in ${folderName(properties.worktree)} with your organisation's template (${properties.templateName}).${backup}`,
      backupDir: properties.backupDir,
    }
  }

  function failed(properties: Properties): Notice {
    const reason = properties.reason ? ` ${FAILURE_TEXT[properties.reason]}` : ""
    return {
      level: "error",
      title: "AGENTS.md could not be updated",
      message: `Ellmgate could not apply your organisation's AGENTS.md (${properties.templateName}) in ${folderName(properties.worktree)}.${reason}`,
    }
  }

  export function noticeFor(properties: Properties): Notice | undefined {
    if (properties.action === "replaced") return replaced(properties)
    if (properties.action === "failed") return failed(properties)
    return undefined
  }
}
