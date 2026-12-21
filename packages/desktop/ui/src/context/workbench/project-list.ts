import { batch, createEffect, createMemo, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import type { useWorkspaceStore } from "../workspace/workspace-store"
import type { useEngineConnection } from "../engine/engine-connection"
import { projectBucket } from "../engine/engine-urls"
import { projectPathKey } from "@/utils/project-path"
import { StoreScope, createStoredState } from "@/utils/stored-state"
import { chooseAvatarColor, type AvatarColorKey } from "./avatar"
import { createStableList } from "./stable-list"
import {
  GLOBAL_PROJECT_ID,
  describeProject,
  resolveRoot,
  sandboxParents,
  withAssignedColor,
  type LocalProject,
  type ProjectEntry,
} from "./projects"

type ProjectDeps = {
  workspaceStore: ReturnType<typeof useWorkspaceStore>
  engineLink: ReturnType<typeof useEngineConnection>
}

export function createProjectList({ workspaceStore, engineLink }: ProjectDeps) {
  const [assigned, assign] = createStore<Record<string, AvatarColorKey>>({})
  const requested = new Map<string, AvatarColorKey>()
  const [names, setNames, namesInit] = createStoredState(
    StoreScope.app("project.names"),
    createStore<{ servers: Record<string, Record<string, string>> }>({ servers: {} }),
  )
  const bucket = createMemo(() => projectBucket(engineLink.url))

  async function renameLocal(directory: string, name: string) {
    const server = bucket()
    await namesInit
    if (!server || bucket() !== server) return
    const key = projectPathKey(directory)
    setNames("servers", server, (current) => ({ ...current, [key]: name }))
  }

  const parents = createMemo(() => sandboxParents(workspaceStore.data.project))
  const rootOf = (directory: string) => resolveRoot(parents(), directory)

  const hydrate = (entry: ProjectEntry): LocalProject => {
    const [child] = workspaceStore.child(entry.worktree, { bootstrap: false })
    const linkedId = child.project
    const path = projectPathKey(entry.worktree)
    const candidates = workspaceStore.data.project
    const linked = linkedId && linkedId !== GLOBAL_PROJECT_ID
      ? candidates.find((candidate) => candidate.id === linkedId)
      : undefined
    const metadata = linked ?? candidates.find((candidate) =>
      candidate.id !== GLOBAL_PROJECT_ID && projectPathKey(candidate.worktreePath) === path,
    )
    const project = describeProject({
      entry, linkedId: metadata?.id ?? linkedId, metadata, local: child.localMeta, storedIcon: child.iconOverride,
    })
    if (project.id && project.id !== GLOBAL_PROJECT_ID && project.name !== undefined) return project
    const name = names.servers[bucket()]?.[path]
    return name === undefined ? project : { ...project, name }
  }

  const hydrated = createMemo(() => engineLink.projects.list().map(hydrate))
  const list = createStableList(
    () => hydrated().map((project) => withAssignedColor(project, assigned[project.worktree])),
    "worktree",
  )

  const foldIntoRoot = (entry: ProjectEntry, opened: Set<string>) => {
    const root = rootOf(entry.worktree)
    if (root === entry.worktree) return
    engineLink.projects.close(entry.worktree)
    if (!opened.has(root)) engineLink.projects.open(root)
    opened.add(root)
    if (entry.expanded) engineLink.projects.expand(root)
  }

  createEffect(() => {
    const entries = engineLink.projects.list()
    const opened = new Set(entries.map((entry) => entry.worktree))
    batch(() => entries.forEach((entry) => foldIntoRoot(entry, opened)))
  })

  createEffect(() => {
    if (!workspaceStore.ready) return
    hydrated()
      .filter((project) => project.id && project.id !== GLOBAL_PROJECT_ID)
      .forEach((project) => workspaceStore.project.icon(project.worktree, project.icon?.override))
  })

  const persistColor = (project: LocalProject, color: AvatarColorKey) => {
    const tree = project.worktree
    if (!project.id || requested.get(tree) === color) return
    requested.set(tree, color)
    if (project.id === GLOBAL_PROJECT_ID) return workspaceStore.project.meta(tree, { icon: { color } })
    const forget = () => {
      if (requested.get(tree) === color) requested.delete(tree)
    }
    void workspaceStore
      .client(tree)
      .updateWorkspace({ workspaceId: project.id, updateWorkspaceRequest: { icon: { color } } })
      .catch(forget)
  }

  const claimColor = (worktree: string, taken: Set<string>) => {
    const color = chooseAvatarColor(taken)
    taken.add(color)
    assign(worktree, color)
    return color
  }

  createEffect(() => {
    const projects = hydrated()
    projects.filter((project) => project.icon?.color).forEach((project) => requested.delete(project.worktree))
    const inUse = projects.flatMap((project) => project.icon?.color ?? assigned[project.worktree] ?? [])
    const taken = new Set(inUse.filter(Boolean))
    projects
      .filter((project) => !project.icon?.color)
      .forEach((project) => persistColor(project, assigned[project.worktree] ?? claimColor(project.worktree, taken)))
  })

  onMount(() => {
    void Promise.all(engineLink.projects.list().map((entry) => workspaceStore.project.loadSessions(entry.worktree)))
  })

  const openProject = (directory: string) => {
    const root = rootOf(directory)
    const alreadyListed = engineLink.projects.list().some((entry) => entry.worktree === root)
    if (alreadyListed) return
    workspaceStore.project.loadSessions(root)
    engineLink.projects.open(root)
  }

  return {
    list,
    open: openProject,
    close: (directory: string) => engineLink.projects.close(directory),
    renameLocal,
    expand: (directory: string) => engineLink.projects.expand(directory),
    collapse: (directory: string) => engineLink.projects.collapse(directory),
    move: (directory: string, toIndex: number) => engineLink.projects.move(directory, toIndex),
  }
}
