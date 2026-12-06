import type { ProjectMeta, State } from "./types"

export const DEFAULT_SESSION_LIMIT = 5

export function emptyPath(): State["path"] {
  return { statePath: "", configPath: "", worktreePath: "", workspacePath: "", homePath: "" }
}

export function emptyProviders(): State["provider"] {
  return []
}

export type CachedDirectoryFields = Pick<State, "localMeta" | "iconOverride" | "repo">

export function createDirectoryState(cached: CachedDirectoryFields): State {
  return {
    ...cached,
    status: "loading",
    project: "",
    provider: emptyProviders(),
    config: undefined,
    path: emptyPath(),
    agent: [],
    command: [],
    session: [],
    sessionTotal: 0,
    limit: DEFAULT_SESSION_LIMIT,
    session_status: {},
    session_diff: {},
    todo: {},
    permission: {},
    question: {},
    mcp: {},
    message: {},
    block: {},
    recoverable: [],
  }
}

export function mergeProjectMeta(previous: ProjectMeta | undefined, patch: ProjectMeta): ProjectMeta {
  const base = previous ?? {}
  return {
    ...base,
    ...patch,
    icon: patch.icon ? { ...base.icon, ...patch.icon } : base.icon,
    commands: patch.commands ? { ...base.commands, ...patch.commands } : base.commands,
  }
}

export function createPinCounter() {
  const counts = new Map<string, number>()
  return {
    add(key: string) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
    release(key: string) {
      const remaining = (counts.get(key) ?? 0) - 1
      if (remaining > 0) counts.set(key, remaining)
      else counts.delete(key)
      return remaining <= 0
    },
    has(key: string) {
      return (counts.get(key) ?? 0) > 0
    },
  }
}
