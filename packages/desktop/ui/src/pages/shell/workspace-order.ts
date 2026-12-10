import { syncWorkspaceOrder, workspaceKey } from "./helpers"

export type WorkspaceLayoutInput = {
  local: string
  sandboxes?: string[]
  saved?: string[]
  current?: string
  pending: (directory: string) => boolean
}

export const projectDirectories = (local: string, sandboxes?: string[]) => [local, ...(sandboxes ?? [])]

export function strayWorkspace(dirs: readonly string[], local: string, current?: string) {
  if (!current || current === local || dirs.includes(current)) return undefined
  return current
}

export function arrangeWorkspaces(input: WorkspaceLayoutInput): string[] {
  const dirs = projectDirectories(input.local, input.sandboxes)
  const stray = strayWorkspace(dirs, input.local, input.current)
  if (!input.saved) return stray ? [...dirs, stray] : dirs
  const merged = syncWorkspaceOrder(input.local, dirs, input.saved)
  if (!stray) return merged
  if (!input.pending(stray)) return [...merged, stray]
  return [input.local, stray, ...merged.filter((directory) => directory !== input.local)]
}

export const sameOrder = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index])

export function moveWorkspace(ids: readonly string[], fromId: string, toId: string): string[] | undefined {
  const from = ids.indexOf(fromId)
  const to = ids.indexOf(toId)
  if (from === -1 || to === -1 || from === to) return undefined
  const rest = ids.filter((_, index) => index !== from)
  return [...rest.slice(0, to), fromId, ...rest.slice(to)]
}

export function orderWithCreated(previous: readonly string[] | undefined, local: string, created: string) {
  const skip = new Set([workspaceKey(local), workspaceKey(created)])
  const others = (previous ?? []).filter((directory) => !skip.has(workspaceKey(directory)))
  return [local, created, ...others]
}

export function expandedWorkspaceDirs(
  dirs: readonly string[],
  local: string,
  expanded: Record<string, boolean>,
  active: string,
) {
  return dirs.filter((directory) => (expanded[directory] ?? directory === local) || directory === active)
}

export function ownerOf<P extends { worktree: string; sandboxes?: string[] }>(
  directory: string,
  projects: readonly P[],
  linkedRoot: () => string | undefined,
) {
  if (!directory) return undefined
  const bySandbox = projects.find((entry) => entry.sandboxes?.includes(directory))
  const byRoot = bySandbox ?? projects.find((entry) => entry.worktree === directory)
  if (byRoot) return byRoot
  const linked = linkedRoot()
  return linked ? projects.find((entry) => entry.worktree === linked) : undefined
}

export function pickStartupProject(list: readonly { worktree: string }[], last: string | undefined, home: string) {
  if (list.length === 0) return last || home
  return (list.find((entry) => entry.worktree === last) ?? list[0])?.worktree
}

export type StartupDestination = Readonly<{ directory: string; newSession: true }>

export function startupDestination(
  list: readonly { worktree: string }[],
  last: string | undefined,
  home: string,
): StartupDestination | undefined {
  const directory = home || pickStartupProject(list, last, home)
  return directory ? { directory, newSession: true } : undefined
}

export function newChatDirectory(home: string | undefined, last: string | undefined): string | undefined {
  return home || last || undefined
}
