import type { Workspace } from "@ellmgate-ai/sdk"
import type { ProjectMeta } from "../workspace/store/types"

export type LocalProject = Partial<Workspace> & { worktree: string; expanded: boolean }

export type ProjectEntry = { worktree: string; expanded: boolean }

export const GLOBAL_PROJECT_ID = "global"

export function sandboxParents(projects: readonly { worktreePath: string; sandboxPaths?: string[] }[]) {
  return new Map(
    projects.flatMap((project) =>
      (project.sandboxPaths ?? []).map((sandbox) => [sandbox, project.worktreePath] as const),
    ),
  )
}

export function resolveRoot(parents: ReadonlyMap<string, string>, directory: string): string {
  const climb = (cursor: string, seen: ReadonlySet<string>): string => {
    const parent = parents.get(cursor)
    if (!parent) return cursor
    if (seen.has(parent)) return directory
    return climb(parent, new Set([...seen, parent]))
  }
  return climb(directory, new Set())
}

export type ProjectSources = {
  entry: ProjectEntry
  linkedId?: string
  metadata?: Workspace
  local?: ProjectMeta
  storedIcon?: string
}

const hasLocalOverride = (local?: ProjectMeta) =>
  [local?.name, local?.commands?.start, local?.icon?.override, local?.icon?.color].some((value) => value !== undefined)

export function describeProject(sources: ProjectSources): LocalProject {
  const { entry, metadata, local } = sources
  const shared: LocalProject = {
    ...(metadata ?? {}),
    ...entry,
    icon: {
      url: metadata?.icon?.url,
      override: metadata?.icon?.override ?? sources.storedIcon,
      color: metadata?.icon?.color,
    },
  }
  const standalone = sources.linkedId === GLOBAL_PROJECT_ID || (metadata?.id === undefined && hasLocalOverride(local))
  if (!standalone) return shared
  return {
    ...shared,
    id: shared.id ?? GLOBAL_PROJECT_ID,
    name: local?.name,
    commands: local?.commands,
    icon: { url: shared.icon?.url, override: local?.icon?.override, color: local?.icon?.color },
  }
}

export function withAssignedColor(project: LocalProject, assigned?: string): LocalProject {
  const color = project.icon?.color ?? assigned
  if (!color) return project
  return { ...project, icon: { ...(project.icon ?? {}), color } }
}
