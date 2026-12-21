import { produce } from "solid-js/store"
import { toBase64Url } from "@ellmgate-ai/util/base64url"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { type AgentSession, idempotencyKey, timestampOf } from "@ellmgate-ai/sdk"
import { WorkspaceReadiness } from "@/utils/workspace-readiness"
import type { LocalProject, useWorkbench } from "@/context/workbench/workbench"
import type { useEngineClient } from "@/context/engine/engine-client"
import type { useWorkspaceStore } from "@/context/workspace/workspace-store"
import type { useLocale } from "@/context/locale/locale"
import { errorMessage, workspaceKey } from "./helpers"
import type { LayoutPageStore } from "./page-store"
import { orderWithCreated } from "./workspace-order"
import { withoutSubtree } from "@/pages/chat/session-tree"

type ActionDeps = {
  engineClient: ReturnType<typeof useEngineClient>
  workspaceStore: ReturnType<typeof useWorkspaceStore>
  i18n: ReturnType<typeof useLocale>
  workbench: ReturnType<typeof useWorkbench>
  page: LayoutPageStore
  navigate: (href: string) => void
  route: () => { dir?: string; id?: string }
  resetHover: () => void
}

export function createWorkspaceActions(deps: ActionDeps) {
  const { engineClient, i18n, workbench, page } = deps
  const client = engineClient.client

  const failToast = (titleKey: Parameters<typeof i18n.t>[0]) => (err: unknown) => {
    showToast({ title: i18n.t(titleKey), description: errorMessage(err, i18n.t("shared.state.requestFailed")) })
    return undefined
  }

  const openFresh = (directory: string) => {
    deps.navigate(`/${toBase64Url(directory)}/session`)
    workbench.mobileSidebar.hide()
  }

  async function archiveSession(session: AgentSession) {
    const [child, setChild] = deps.workspaceStore.child(session.workspacePath)
    const siblings = child.session ?? []
    const position = siblings.findIndex((candidate) => candidate.id === session.id)
    const successor = siblings[position + 1] ?? siblings[position - 1]

    await deps.workspaceStore
      .client(session.workspacePath)
      .updateSession({ sessionId: session.id, updateSessionRequest: { archivedAt: timestampOf(Date.now()) } })
    setChild(
      produce((draft) => {
        const at = draft.session.findIndex((entry) => entry.id === session.id)
        if (at >= 0) draft.session.splice(at, 1)
      }),
    )
    const route = deps.route()
    if (session.id !== route.id) return
    deps.navigate(successor ? `/${route.dir}/session/${successor.id}` : `/${route.dir}/session`)
  }

  async function deleteSession(session: AgentSession): Promise<boolean> {
    const [child, setChild] = deps.workspaceStore.child(session.workspacePath)
    const before = child.session ?? []
    const roots = before.filter((entry) => !entry.parentId)
    const position = roots.findIndex((entry) => entry.id === session.id)
    const successor = session.parentId
      ? before.find((entry) => entry.id === session.parentId)
      : (roots[position + 1] ?? roots[position - 1])
    const deleted = await deps.workspaceStore
      .client(session.workspacePath)
      .deleteSession({ sessionId: session.id })
      .then((response) => response.response?.ok === true)
      .catch(() => false)
    if (!deleted) {
      showToast({ title: i18n.t("chats.delete.failed"), description: i18n.t("shared.state.requestFailed") })
      return false
    }
    const after = withoutSubtree(before, session.id)
    setChild("session", (current) => withoutSubtree(current, session.id))
    const route = deps.route()
    const viewed = route.id
    const viewingRemoved =
      viewed !== undefined && before.some((entry) => entry.id === viewed) && !after.some((entry) => entry.id === viewed)
    if (!viewingRemoved) return true
    deps.navigate(successor ? `/${route.dir}/session/${successor.id}` : `/${route.dir}/session`)
    return true
  }

  async function createWorkspace(project: LocalProject) {
    deps.resetHover()
    const created = await deps.workspaceStore
      .client(project.worktree)
      .createWorktree({ "Idempotency-Key": idempotencyKey() })
      .then((response) => response.data?.data)
      .catch(failToast("worktrees.createFailed"))
    if (!created?.path) return

    const directory = created.path
    page.setWorkspaceName(directory, created.branch, project.id, created.branch)
    WorkspaceReadiness.markPending(directory)
    const key = workspaceKey(directory)
    page.setStore("workspaceExpanded", key, true)
    if (key !== directory) page.setStore("workspaceExpanded", directory, true)
    page.setStore("workspaceOrder", project.worktree, (previous) =>
      orderWithCreated(previous, project.worktree, directory),
    )
    deps.workspaceStore.child(directory)
    openFresh(directory)
  }

  return { archiveSession, deleteSession, createWorkspace }
}
