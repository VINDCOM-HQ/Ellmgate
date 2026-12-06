type PipelineOp = () => Promise<unknown>

export interface FakeSessionRedis {
  readonly keys: () => readonly string[]
  set(key: string, value: string, ...rest: unknown[]): Promise<"OK">
  get(key: string): Promise<string | null>
  del(...keys: string[]): Promise<number>
  sadd(key: string, member: string): Promise<number>
  srem(key: string, ...members: string[]): Promise<number>
  smembers(key: string): Promise<string[]>
  scard(key: string): Promise<number>
  expire(): Promise<number>
  pipeline(): FakePipeline
}

interface FakePipeline {
  get(key: string): FakePipeline
  del(key: string): FakePipeline
  srem(key: string, member: string): FakePipeline
  exec(): Promise<Array<[Error | null, unknown]>>
}

export function createFakeSessionRedis(): FakeSessionRedis {
  let store: ReadonlyMap<string, string> = new Map()
  let sets: ReadonlyMap<string, ReadonlySet<string>> = new Map()

  const removeKey = (key: string): number => {
    const had = store.has(key) || sets.has(key)
    store = new Map([...store].filter(([k]) => k !== key))
    sets = new Map([...sets].filter(([k]) => k !== key))
    return had ? 1 : 0
  }

  const removeMembers = (key: string, members: readonly string[]): number => {
    const current = sets.get(key)
    if (!current) return 0
    const next = new Set([...current].filter((m) => !members.includes(m)))
    sets = new Map([...sets, [key, next]])
    return current.size - next.size
  }

  const client: FakeSessionRedis = {
    keys: () => [...store.keys()],
    async set(key, value) {
      store = new Map([...store, [key, value]])
      return "OK"
    },
    async get(key) {
      return store.get(key) ?? null
    },
    async del(...keys) {
      return keys.reduce((count, key) => count + removeKey(key), 0)
    },
    async sadd(key, member) {
      const current = sets.get(key) ?? new Set<string>()
      sets = new Map([...sets, [key, new Set([...current, member])]])
      return current.has(member) ? 0 : 1
    },
    async srem(key, ...members) {
      return removeMembers(key, members)
    },
    async smembers(key) {
      return [...(sets.get(key) ?? [])]
    },
    async scard(key) {
      return sets.get(key)?.size ?? 0
    },
    async expire() {
      return 1
    },
    pipeline() {
      let ops: readonly PipelineOp[] = []
      const pipeline: FakePipeline = {
        get(key) {
          ops = [...ops, async () => store.get(key) ?? null]
          return pipeline
        },
        del(key) {
          ops = [...ops, async () => removeKey(key)]
          return pipeline
        },
        srem(key, member) {
          ops = [...ops, async () => removeMembers(key, [member])]
          return pipeline
        },
        async exec() {
          const results: Array<[Error | null, unknown]> = []
          for (const op of ops) {
            results.push([null, await op()])
          }
          return results
        },
      }
      return pipeline
    },
  }
  return client
}
