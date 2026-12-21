import { useNavigate } from "@solidjs/router"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { idempotencyKey } from "@ellmgate-ai/sdk"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useLocale } from "@/context/locale/locale"
import { useWorkbench } from "@/context/workbench/workbench"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { WorkspaceReadiness } from "@/utils/workspace-readiness"
import { worktreeChoice } from "./submit-rules"

export type SubmitTarget = { directory: string; client: ReturnType<typeof useDirectoryClient>["client"] }
export type FailureReporter = (title: string, error: unknown, sessionId?: string) => void

export function useSubmitTargets(report: FailureReporter) {
  const workspace = useDirectoryClient()
  const go = useNavigate()
  const children = useWorkspaceStore()
  const panes = useWorkbench()
  const { t } = useLocale()

  const current = (): SubmitTarget => ({ directory: workspace.directory, client: workspace.client })

  const clientFor = (directory: string): SubmitTarget => {
    if (directory === workspace.directory) return current()
    children.child(directory)
    return { directory, client: children.client(directory) }
  }

  const freshWorktree = async () => {
    const title = t("compose.fail.worktree")
    try {
      const { data } = await workspace.client.createWorktree({ "Idempotency-Key": idempotencyKey() })
      const worktree = data?.data
      if (worktree?.path) {
        WorkspaceReadiness.markPending(worktree.path)
        return worktree.path
      }
      showToast({ title, description: t("shared.state.requestFailed") })
    } catch (error) {
      report(title, error)
    }
    return undefined
  }

  const directoryFor = async (selection: string | undefined) => {
    const choice = worktreeChoice(selection)
    if (choice.kind === "create") return freshWorktree()
    return choice.kind === "existing" ? choice.directory : workspace.directory
  }

  const forNewSession = async (selection: string | undefined, onChosen?: () => void) => {
    const directory = await directoryFor(selection)
    if (!directory) return undefined
    onChosen?.()
    return clientFor(directory)
  }

  const openSession = async (target: SubmitTarget) => {
    try {
      const { data } = await target.client.createSession({ "Idempotency-Key": idempotencyKey() })
      const session = data?.data
      if (!session) {
        showToast({ title: t("compose.fail.session"), description: t("shared.state.requestFailed") })
        return undefined
      }
      return session
    } catch (error) {
      report(t("compose.fail.session"), error)
      return undefined
    }
  }

  const focusSession = (directory: string, sessionId: string) => {
    const slug = toBase64Url(directory)
    panes.handoff.setTabs(slug, sessionId)
    go(`/${slug}/session/${sessionId}`)
  }

  return { current, forNewSession, openSession, focusSession }
}
