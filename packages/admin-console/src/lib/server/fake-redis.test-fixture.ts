type PipelineOp = () => unknown

export class FakeRedisPipeline {
  private ops: readonly PipelineOp[] = []

  constructor(private readonly redis: FakeRedis) {}

  del(key: string): FakeRedisPipeline {
    this.ops = [...this.ops, () => this.redis.delSync(key)]
    return this
  }

  async exec(): Promise<Array<[Error | null, unknown]>> {
    const failure = this.redis.pipelineFailure
    return this.ops.map((op): [Error | null, unknown] => (failure ? [failure, null] : [null, op()]))
  }
}

export class FakeRedis {
  private values: ReadonlyMap<string, string> = new Map()
  private sets: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  private ttls: ReadonlyMap<string, number> = new Map()
  pipelineFailure: Error | null = null
  expireCalls: ReadonlyArray<{ key: string; seconds: number; mode?: string }> = []

  reset(): void {
    this.values = new Map()
    this.sets = new Map()
    this.ttls = new Map()
    this.pipelineFailure = null
    this.expireCalls = []
  }

  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null
  }

  hasKey(key: string): boolean {
    return this.values.has(key) || this.sets.has(key)
  }

  ttlOf(key: string): number {
    return this.ttls.get(key) ?? -1
  }

  delSync(key: string): number {
    const had = this.values.has(key) || this.sets.has(key)
    this.values = new Map([...this.values].filter(([k]) => k !== key))
    this.sets = new Map([...this.sets].filter(([k]) => k !== key))
    this.ttls = new Map([...this.ttls].filter(([k]) => k !== key))
    return had ? 1 : 0
  }

  async set(key: string, value: string, mode?: string, seconds?: number): Promise<"OK"> {
    this.values = new Map([...this.values, [key, value]])
    if (mode === "EX" && typeof seconds === "number") this.ttls = new Map([...this.ttls, [key, seconds]])
    return "OK"
  }

  async getdel(key: string): Promise<string | null> {
    const value = this.values.get(key) ?? null
    if (value !== null) this.delSync(key)
    return value
  }

  async del(...keys: string[]): Promise<number> {
    return keys.reduce((count, key) => count + this.delSync(key), 0)
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    const current = this.sets.get(key) ?? new Set<string>()
    const next = new Set([...current, ...members])
    this.sets = new Map([...this.sets, [key, next]])
    return next.size - current.size
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    const current = this.sets.get(key)
    if (!current) return 0
    const next = new Set([...current].filter((member) => !members.includes(member)))
    this.sets =
      next.size === 0 ? new Map([...this.sets].filter(([k]) => k !== key)) : new Map([...this.sets, [key, next]])
    return current.size - next.size
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])]
  }

  async ttl(key: string): Promise<number> {
    if (!this.values.has(key) && !this.sets.has(key)) return -2
    return this.ttls.get(key) ?? -1
  }

  async expire(key: string, seconds: number, mode?: "NX" | "XX" | "GT" | "LT"): Promise<number> {
    this.expireCalls = [...this.expireCalls, { key, seconds, ...(mode ? { mode } : {}) }]
    if (!this.values.has(key) && !this.sets.has(key)) return 0
    const current = this.ttls.get(key)
    if (mode === "NX" && current !== undefined) return 0
    if (mode === "XX" && current === undefined) return 0
    if (mode === "GT" && (current === undefined || seconds <= current)) return 0
    if (mode === "LT" && current !== undefined && seconds >= current) return 0
    this.ttls = new Map([...this.ttls, [key, seconds]])
    return 1
  }

  pipeline(): FakeRedisPipeline {
    return new FakeRedisPipeline(this)
  }
}
