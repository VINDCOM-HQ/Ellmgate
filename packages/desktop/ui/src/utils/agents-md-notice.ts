import type { EventFrame } from "@ellmgate-ai/sdk"
import { AgentsMdSync } from "@vindcom/platform-core/schemas/agents-md-sync"
import type { ToastOptions } from "@ellmgate-ai/ui/feedback/toast"

export interface AgentsMdToastDeps {
  openBackupFolderLabel: string
  dismissLabel: string
  openPath?: (path: string) => Promise<void>
}

function syncNotice(frame: EventFrame): AgentsMdSync.Notice | undefined {
  if (frame.event !== "workspace.instructions.synced") return undefined
  const parsed = AgentsMdSync.Properties.safeParse({ ...frame.data, worktree: frame.data.worktreePath })
  return parsed.success ? AgentsMdSync.noticeFor(parsed.data) : undefined
}

export function agentsMdToast(frame: EventFrame, deps: AgentsMdToastDeps): ToastOptions | undefined {
  const notice = syncNotice(frame)
  if (!notice) return undefined
  const backupDir = notice.backupDir
  const openPath = deps.openPath
  const actions =
    backupDir && openPath
      ? [
          {
            label: deps.openBackupFolderLabel,
            onClick: () => {
              void openPath(backupDir).catch(() => undefined)
            },
          },
          { label: deps.dismissLabel, onClick: "dismiss" as const },
        ]
      : undefined
  return {
    title: notice.title,
    description: notice.message,
    glyph: notice.level === "info" ? "circle-check" : "circle-ban-sign",
    tone: notice.level === "error" ? "error" : "neutral",
    sticky: notice.level !== "info" || actions !== undefined,
    actions,
  }
}
