import { AgentsMdSync } from "@vindcom/platform-core/schemas/agents-md-sync"

export const OPEN_BACKUP_FOLDER = "Open backup folder"

export interface AgentsMdNoticeHost {
  showInformationMessage(message: string, ...items: string[]): Thenable<string | undefined>
  showErrorMessage(message: string, ...items: string[]): Thenable<string | undefined>
  openFolder(path: string): Thenable<unknown>
}

function present(host: AgentsMdNoticeHost, notice: AgentsMdSync.Notice, items: string[]): Thenable<string | undefined> {
  const text = `${notice.title}: ${notice.message}`
  if (notice.level === "error") return host.showErrorMessage(text, ...items)
  return host.showInformationMessage(text, ...items)
}

function noticeFromSynced(data: Record<string, unknown>): AgentsMdSync.Notice | undefined {
  const parsed = AgentsMdSync.Properties.safeParse({ ...data, worktree: data.worktreePath })
  return parsed.success ? AgentsMdSync.noticeFor(parsed.data) : undefined
}

export async function showAgentsMdNotice(data: Record<string, unknown>, host: AgentsMdNoticeHost): Promise<boolean> {
  const notice = noticeFromSynced(data)
  if (!notice) return false
  const backupDir = notice.backupDir
  const items = backupDir ? [OPEN_BACKUP_FOLDER] : []
  const choice = await present(host, notice, items)
  if (choice === OPEN_BACKUP_FOLDER && backupDir) await host.openFolder(backupDir)
  return true
}
