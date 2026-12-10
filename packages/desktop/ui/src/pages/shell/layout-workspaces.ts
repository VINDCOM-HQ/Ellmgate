import { createEffect, createMemo, type Accessor } from "solid-js"
import type { AgentSession } from "@ellmgate-ai/sdk"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { useWorkbench, type LocalProject } from "@/context/workbench/workbench"
import { WorkspaceReadiness } from "@/utils/workspace-readiness"
import { sortedRootSessions, syncWorkspaceOrder } from "./helpers"
import type { LayoutPageStore } from "./page-store"
import { arrangeWorkspaces, expandedWorkspaceDirs, ownerOf, projectDirectories, sameOrder } from "./workspace-order"

type WorkspaceDeps = {
  page: LayoutPageStore
  currentDir: Accessor<string>
  ready: Accessor<boolean>
}

export function useLayoutWorkspaces(deps: WorkspaceDeps) {
  const synced = useWorkspaceStore()
  const panes = useWorkbench()
  const { store, setStore } = deps.page
  const projects = () => panes.projects.list()
  const groupsWorkspaces = (project: LocalProject | undefined) =>
    project?.vcs === "git" && panes.sidebar.workspaces(project.worktree)()

  const linkedRoot = () => {
    const [child] = synced.child(deps.currentDir(), { bootstrap: false })
    const projectId = child.project
    return projectId ? synced.data.project.find((meta) => meta.id === projectId)?.worktreePath : undefined
  }

  const currentProject = createMemo(() => ownerOf(deps.currentDir(), projects(), linkedRoot))
  const workspacesEnabled = createMemo(() => groupsWorkspaces(currentProject()))

  const orderedWorkspaces = (project: LocalProject) =>
    arrangeWorkspaces({
      local: project.worktree,
      sandboxes: project.sandboxPaths,
      saved: store.workspaceOrder[project.worktree],
      current: currentProject()?.worktree === project.worktree ? deps.currentDir() : undefined,
      pending: (directory) => WorkspaceReadiness.lookup(directory)?.status === "pending",
    })

  const openWorkspaces = (project: LocalProject, dirs: string[]) =>
    expandedWorkspaceDirs(dirs, project.worktree, store.workspaceExpanded, deps.currentDir())

  const currentSessions = createMemo((): AgentSession[] => {
    const project = currentProject()
    if (!project) return []
    const now = Date.now()
    if (!workspacesEnabled())
      return sortedRootSessions(synced.child(project.worktree)[0].session, project.worktree, now)
    return openWorkspaces(project, orderedWorkspaces(project)).flatMap((dir) =>
      sortedRootSessions(synced.child(dir, { bootstrap: true })[0].session, dir, now),
    )
  })

  createEffect(() => {
    const project = currentProject()
    if (!deps.ready() || !project) return
    const saved = store.workspaceOrder[project.worktree]
    const merged = syncWorkspaceOrder(
      project.worktree,
      projectDirectories(project.worktree, project.sandboxPaths),
      saved,
    )
    if (!saved || !sameOrder(merged, saved)) setStore("workspaceOrder", project.worktree, merged)
  })

  createEffect(() => {
    if (!deps.ready()) return
    const list = projects()
    const stale = Object.entries(store.workspaceExpanded).filter(([dir, open]) => {
      if (!open) return false
      const owner = list.find((entry) => entry.worktree === dir || entry.sandboxPaths?.includes(dir))
      return Boolean(owner) && !groupsWorkspaces(owner)
    })
    stale.forEach(([dir]) => setStore("workspaceExpanded", dir, false))
  })

  createEffect(() => {
    const project = currentProject()
    if (!project) return
    const all = projectDirectories(project.worktree, project.sandboxPaths)
    const dirs = workspacesEnabled() ? openWorkspaces(project, all) : [project.worktree]
    dirs.forEach((dir) => synced.project.loadSessions(dir))
  })

  return { currentProject, workspacesEnabled, currentSessions }
}
