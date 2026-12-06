import { uniqueBy, type SessionHit } from "./entries"

export type SessionLister = (directory: string) => Promise<ReadonlyArray<Omit<SessionHit, "description" | "directory">>>

export function createSessionSearch(input: {
  directories: () => readonly string[]
  describe: (directory: string) => string
  list: SessionLister
}) {
  const state = {
    generation: 0,
    pending: undefined as Promise<SessionHit[]> | undefined,
    cached: undefined as SessionHit[] | undefined,
  }

  const fetchDirectory = async (directory: string): Promise<SessionHit[]> => {
    const description = input.describe(directory)
    const found = await input.list(directory).catch(() => [])
    return found.map((session) => ({ ...session, description, directory }))
  }

  const load = async (generation: number, directories: readonly string[]) => {
    const batches = await Promise.all(directories.map(fetchDirectory))
    if (generation !== state.generation) return []
    const merged = uniqueBy(batches.flat(), (hit) => `${hit.directory}:${hit.id}`)
    state.cached = merged
    return merged
  }

  return (query: string): SessionHit[] | Promise<SessionHit[]> => {
    if (!query.trim()) {
      state.generation += 1
      state.pending = undefined
      state.cached = undefined
      return []
    }
    if (state.cached) return state.cached
    if (state.pending) return state.pending
    const directories = input.directories()
    if (directories.length === 0) return []
    const request = load(state.generation, directories)
      .catch(() => [])
      .finally(() => {
        state.pending = undefined
      })
    state.pending = request
    return request
  }
}
