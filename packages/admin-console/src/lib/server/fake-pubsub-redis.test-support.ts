type MessageListener = (channel: string, message: string) => void

type StoredValue = { readonly value: string; readonly expiresAt: number | null }

export interface FakePubSubRedis {
  readonly command: FakeCommandClient
  readonly subscriber: FakeSubscriberClient
  readonly published: ReadonlyArray<{ channel: string; message: string }>
  readonly subscribedChannels: () => readonly string[]
  readonly attachRemote: (channel: string, listener: (message: string) => void) => () => void
  readonly ttlOf: (key: string) => number | null
  readonly put: (key: string, value: string) => void
  readonly failCommands: (fail: boolean) => void
  readonly failSubscribe: (fail: boolean) => void
  readonly settle: () => Promise<void>
}

export interface FakeCommandClient {
  set(key: string, value: string, ...options: Array<string | number>): Promise<"OK" | null>
  get(key: string): Promise<string | null>
  del(key: string): Promise<number>
  eval(script: string, keyCount: number, key: string, ...args: string[]): Promise<number>
  publish(channel: string, message: string): Promise<number>
}

export interface FakeSubscriberClient {
  subscribe(channel: string): Promise<number>
  unsubscribe(channel: string): Promise<number>
  on(event: "message", listener: MessageListener): FakeSubscriberClient
}

export function createFakePubSubRedis(): FakePubSubRedis {
  let store: ReadonlyMap<string, StoredValue> = new Map()
  let localChannels: ReadonlySet<string> = new Set()
  let remotes: ReadonlyMap<string, ReadonlySet<(message: string) => void>> = new Map()
  let listeners: readonly MessageListener[] = []
  let published: ReadonlyArray<{ channel: string; message: string }> = []
  let commandsFail = false
  let subscribeFails = false
  let deliveries: Promise<void> = Promise.resolve()

  const live = (key: string): StoredValue | null => {
    const entry = store.get(key)
    if (!entry) return null
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      store = new Map([...store].filter(([k]) => k !== key))
      return null
    }
    return entry
  }

  const guard = (): void => {
    if (commandsFail) throw new Error("redis unavailable")
  }

  const command: FakeCommandClient = {
    async set(key, value, ...options) {
      guard()
      const words = options.map((option) => String(option).toUpperCase())
      if (words.includes("NX") && live(key)) return null
      if (words.includes("XX") && !live(key)) return null
      const pxIndex = words.indexOf("PX")
      const exIndex = words.indexOf("EX")
      const ttl =
        pxIndex >= 0 ? Number(options[pxIndex + 1]) : exIndex >= 0 ? Number(options[exIndex + 1]) * 1000 : null
      store = new Map([...store, [key, { value, expiresAt: ttl === null ? null : Date.now() + ttl }]])
      return "OK"
    },
    async get(key) {
      guard()
      return live(key)?.value ?? null
    },
    async del(key) {
      guard()
      if (!live(key)) return 0
      store = new Map([...store].filter(([k]) => k !== key))
      return 1
    },
    async eval(script, _keyCount, key, ...args) {
      guard()
      const entry = live(key)
      if (!entry || entry.value !== args[0]) return 0
      if (script.includes("PEXPIRE")) {
        store = new Map([...store, [key, { value: entry.value, expiresAt: Date.now() + Number(args[1]) }]])
        return 1
      }
      if (script.includes("DEL")) {
        store = new Map([...store].filter(([k]) => k !== key))
        return 1
      }
      throw new Error("unsupported script")
    },
    async publish(channel, message) {
      guard()
      published = [...published, { channel, message }]
      const remoteListeners = [...(remotes.get(channel) ?? [])]
      const local = localChannels.has(channel) ? 1 : 0
      deliveries = deliveries.then(async () => {
        await Promise.resolve()
        remoteListeners.forEach((listener) => listener(message))
        if (local) listeners.forEach((listener) => listener(channel, message))
      })
      return remoteListeners.length + local
    },
  }

  const subscriber: FakeSubscriberClient = {
    async subscribe(channel) {
      if (subscribeFails) throw new Error("redis unavailable")
      localChannels = new Set([...localChannels, channel])
      return localChannels.size
    },
    async unsubscribe(channel) {
      localChannels = new Set([...localChannels].filter((entry) => entry !== channel))
      return localChannels.size
    },
    on(_event, listener) {
      listeners = [...listeners, listener]
      return subscriber
    },
  }

  return {
    command,
    subscriber,
    get published() {
      return published
    },
    subscribedChannels: () => [...localChannels],
    attachRemote(channel, listener) {
      remotes = new Map([...remotes, [channel, new Set([...(remotes.get(channel) ?? []), listener])]])
      return () => {
        remotes = new Map([
          ...remotes,
          [channel, new Set([...(remotes.get(channel) ?? [])].filter((entry) => entry !== listener))],
        ])
      }
    },
    ttlOf(key) {
      const entry = live(key)
      if (!entry || entry.expiresAt === null) return null
      return entry.expiresAt - Date.now()
    },
    put(key, value) {
      store = new Map([...store, [key, { value, expiresAt: null }]])
    },
    failCommands(fail) {
      commandsFail = fail
    },
    failSubscribe(fail) {
      subscribeFails = fail
    },
    async settle() {
      await deliveries
      await deliveries
    },
  }
}
