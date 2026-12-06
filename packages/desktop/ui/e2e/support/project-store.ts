export const SERVER_STORE_KEY = "ellmgate.global.dat:server"

export type ProjectStoreSeed = {
  readonly origins: readonly string[]
  readonly directories: readonly string[]
}

export function mergeProjectStore(raw: string | null, seed: ProjectStoreSeed): string {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

  const decode = (text: string | null): Record<string, unknown> => {
    if (!text) return {}
    try {
      const value: unknown = JSON.parse(text)
      return isRecord(value) ? value : {}
    } catch {
      return {}
    }
  }

  const knownEntries = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value)
      ? value.filter((entry): entry is Record<string, unknown> => isRecord(entry) && typeof entry.worktree === "string")
      : []

  const withDirectory = (entries: Array<Record<string, unknown>>, directory: string) =>
    entries.some((entry) => entry.worktree === directory)
      ? entries
      : [{ worktree: directory, expanded: true }, ...entries]

  const current = decode(raw)
  const byOrigin = isRecord(current.projects) ? current.projects : {}

  const projects = seed.origins.reduce<Record<string, unknown>>(
    (acc, origin) => ({
      ...acc,
      [origin]: seed.directories.reduce(withDirectory, knownEntries(acc[origin])),
    }),
    { ...byOrigin },
  )

  return JSON.stringify({
    list: Array.isArray(current.list) ? current.list : [],
    projects,
    lastProject: isRecord(current.lastProject) ? current.lastProject : {},
  })
}

export function projectStoreInitScript(seed: ProjectStoreSeed): string {
  const key = JSON.stringify(SERVER_STORE_KEY)
  const merge = mergeProjectStore.toString()
  return `(() => { const merge = ${merge}; localStorage.setItem(${key}, merge(localStorage.getItem(${key}), ${JSON.stringify(seed)})); })();`
}
