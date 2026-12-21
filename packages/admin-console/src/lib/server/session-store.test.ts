import { beforeEach, describe, expect, mock, test, afterAll } from "bun:test"
import * as __actualEnv from "#runtime-env"
import { Encryption } from "@vindcom/platform-core/security/encryption"

const ENCRYPTION_KEY = "test-encryption-key-0123456789abcdef"
function createFakeRedis() {
  const store = new Map<string, string>()
  const sets = new Map<string, Set<string>>()

  const client = {
    store,
    sets,
    async set(key: string, value: string, _ex?: string, _ttl?: number) {
      store.set(key, value)
      return "OK"
    },
    async get(key: string) {
      return store.get(key) ?? null
    },
    async del(key: string) {
      const had = store.delete(key)
      return had ? 1 : 0
    },
    async sadd(key: string, member: string) {
      const set = sets.get(key) ?? new Set<string>()
      set.add(member)
      sets.set(key, set)
      return 1
    },
    async srem(key: string, ...members: string[]) {
      const set = sets.get(key)
      if (!set) return 0
      let removed = 0
      for (const m of members) {
        if (set.delete(m)) removed++
      }
      return removed
    },
    async smembers(key: string) {
      return [...(sets.get(key) ?? [])]
    },
    async expire() {
      return 1
    },
    pipeline() {
      const ops: Array<() => Promise<unknown>> = []
      const p = {
        get: (key: string) => {
          ops.push(async () => store.get(key) ?? null)
          return p
        },
        del: (key: string) => {
          ops.push(async () => {
            store.delete(key)
            return 1
          })
          return p
        },
        srem: (key: string, member: string) => {
          ops.push(async () => {
            sets.get(key)?.delete(member)
            return 1
          })
          return p
        },
        async exec() {
          const results: Array<[Error | null, unknown]> = []
          for (const op of ops) {
            results.push([null, await op()])
          }
          return results
        },
      }
      return p
    },
  }
  return client
}

let fakeRedis: ReturnType<typeof createFakeRedis>
let loggedCalls: Array<{ level: string; message: string; context?: Record<string, unknown> }> = []
const REFUSAL_MESSAGE = "session_store.session_refused"

function refusalLogs() {
  return loggedCalls.filter((call) => call.message === REFUSAL_MESSAGE)
}

function recordLog(level: string) {
  return (message: string, context?: Record<string, unknown>) => {
    loggedCalls = [...loggedCalls, { level, message, context }]
  }
}

function forgedPlaintextSession() {
  const now = Date.now()
  return {
    id: "f".repeat(64),
    csrfToken: "forged-csrf-token-value",
    tenantId: baseParams.tenantId,
    userId: baseParams.userId,
    email: baseParams.email,
    displayName: baseParams.displayName,
    groups: baseParams.groups,
    directoryId: baseParams.directoryId,
    idpType: baseParams.idpType,
    idpToken: "FORGED_PLAINTEXT_TOKEN",
    idpTokenExp: baseParams.idpTokenExp,
    refreshToken: null,
    createdAt: now,
    lastActivityAt: now,
    idleTimeoutMs: 30 * 60 * 1000,
    absoluteTimeoutMs: 8 * 60 * 60 * 1000,
    createdFromIp: baseParams.clientIp,
  }
}
let SessionStore: typeof import("./session-store").SessionStore
const SESSION_PREFIX = "session:"

beforeEach(async () => {
  fakeRedis = createFakeRedis()
  loggedCalls = []
  mock.module("./server-logger", () => ({
    logger: {
      debug: recordLog("debug"),
      info: recordLog("info"),
      warn: recordLog("warn"),
      error: recordLog("error"),
    },
  }))
  mock.module("./redis", () => ({
    getCommandClient: async () => fakeRedis,
  }))
  mock.module("#runtime-env", () => ({
    ...__actualEnv,
    env: () => ({ ENCRYPTION_KEY }),
  }))
  mock.module("./credential-state-store", () => ({
    CredentialStateStore: { read: async () => ({ credentialVersion: 0, tokensValidAfter: null, enabled: true }) },
  }))
  SessionStore = (await import("./session-store")).SessionStore
})

const baseParams = {
  tenantId: "tenant-1",
  userId: "user-1",
  email: "alice@example.com",
  displayName: "Alice Example",
  groups: ["eng", "admins"],
  directoryId: "dir-1",
  idpType: "entra",
  idpToken: "SENSITIVE_ACCESS_TOKEN_eyJhbGciOiJ",
  idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
  refreshToken: "SENSITIVE_REFRESH_TOKEN_value",
  clientIp: "203.0.113.5",
}

describe("SessionStore at-rest encryption", () => {
  test("create() stores ciphertext — no plaintext tokens or PII in Redis (CWE-312)", async () => {
    const session = await SessionStore.create(baseParams)
    const raw = fakeRedis.store.get(`${SESSION_PREFIX}${session.id}`)
    expect(raw).toBeDefined()

    expect(raw).not.toContain("SENSITIVE_ACCESS_TOKEN")
    expect(raw).not.toContain("SENSITIVE_REFRESH_TOKEN")
    expect(raw).not.toContain("alice@example.com")
    expect(raw).not.toContain("Alice Example")
    expect(() => JSON.parse(raw as string)).toThrow()

    const decrypted = JSON.parse(await Encryption.decrypt(raw as string, ENCRYPTION_KEY))
    expect(decrypted.idpToken).toBe(baseParams.idpToken)
    expect(decrypted.refreshToken).toBe(baseParams.refreshToken)
    expect(decrypted.email).toBe(baseParams.email)
  })

  test("get() decrypts and returns the original session", async () => {
    const created = await SessionStore.create(baseParams)
    const loaded = await SessionStore.get(created.id)
    expect(loaded).not.toBeNull()
    expect(loaded?.idpToken).toBe(baseParams.idpToken)
    expect(loaded?.refreshToken).toBe(baseParams.refreshToken)
    expect(loaded?.email).toBe(baseParams.email)
    expect(loaded?.groups).toEqual(baseParams.groups)
  })

  test("touch() re-encrypts (still no plaintext) and preserves data", async () => {
    const created = await SessionStore.create(baseParams)
    await SessionStore.touch(created.id)
    const raw = fakeRedis.store.get(`${SESSION_PREFIX}${created.id}`)
    expect(raw).not.toContain("SENSITIVE_ACCESS_TOKEN")
    const loaded = await SessionStore.get(created.id)
    expect(loaded?.idpToken).toBe(baseParams.idpToken)
    expect(loaded?.lastActivityAt).toBeGreaterThanOrEqual(created.lastActivityAt)
  })

  test("updateTokens() persists new tokens encrypted and keeps old refresh when null", async () => {
    const created = await SessionStore.create(baseParams)

    await SessionStore.updateTokens(created.id, "NEW_ACCESS_TOKEN", created.idpTokenExp + 600, "NEW_REFRESH_TOKEN")
    let raw = fakeRedis.store.get(`${SESSION_PREFIX}${created.id}`)
    expect(raw).not.toContain("NEW_ACCESS_TOKEN")
    expect(raw).not.toContain("NEW_REFRESH_TOKEN")
    let loaded = await SessionStore.get(created.id)
    expect(loaded?.idpToken).toBe("NEW_ACCESS_TOKEN")
    expect(loaded?.refreshToken).toBe("NEW_REFRESH_TOKEN")

    await SessionStore.updateTokens(created.id, "NEWER_ACCESS_TOKEN", created.idpTokenExp + 1200, null)
    loaded = await SessionStore.get(created.id)
    expect(loaded?.idpToken).toBe("NEWER_ACCESS_TOKEN")
    expect(loaded?.refreshToken).toBe("NEW_REFRESH_TOKEN")
  })

  test("updateTimeouts() persists new timeouts encrypted", async () => {
    const created = await SessionStore.create(baseParams)
    await SessionStore.updateTimeouts(created.id, 11 * 60 * 1000, 6 * 60 * 60 * 1000)
    const raw = fakeRedis.store.get(`${SESSION_PREFIX}${created.id}`)
    expect(() => JSON.parse(raw as string)).toThrow()
    const loaded = await SessionStore.get(created.id)
    expect(loaded?.idleTimeoutMs).toBe(11 * 60 * 1000)
    expect(loaded?.absoluteTimeoutMs).toBe(6 * 60 * 60 * 1000)
  })

  test("listForUser() decrypts all sessions for a user", async () => {
    const a = await SessionStore.create(baseParams)
    const b = await SessionStore.create({ ...baseParams, idpToken: "SECOND_TOKEN" })
    const list = await SessionStore.listForUser(baseParams.tenantId, baseParams.userId)
    const ids = list.map((s) => s.id).sort()
    expect(ids).toEqual([a.id, b.id].sort())
    expect(list.find((s) => s.id === b.id)?.idpToken).toBe("SECOND_TOKEN")
  })

  test("destroy() removes the session and its user-set membership", async () => {
    const created = await SessionStore.create(baseParams)
    await SessionStore.destroy(created.id)
    expect(fakeRedis.store.get(`${SESSION_PREFIX}${created.id}`)).toBeUndefined()
    const list = await SessionStore.listForUser(baseParams.tenantId, baseParams.userId)
    expect(list.map((s) => s.id)).not.toContain(created.id)
  })

  test("get() refuses a plaintext JSON session written directly to Redis", async () => {
    const forged = forgedPlaintextSession()
    fakeRedis.store.set(`${SESSION_PREFIX}${forged.id}`, JSON.stringify(forged))

    expect(await SessionStore.get(forged.id)).toBeNull()
    expect(refusalLogs()).toHaveLength(1)
  })

  test("every mutating reader refuses a plaintext JSON session and never re-seals it", async () => {
    const forged = forgedPlaintextSession()
    const key = `${SESSION_PREFIX}${forged.id}`
    const plaintext = JSON.stringify(forged)
    fakeRedis.store.set(key, plaintext)

    await SessionStore.touch(forged.id)
    await SessionStore.updateTokens(forged.id, "X", forged.idpTokenExp, null)
    await SessionStore.updateTimeouts(forged.id, 1000, 2000)
    await SessionStore.setRlsBypass(forged.id, Date.now() + 60_000)
    await SessionStore.updateTenantId(forged.id, "tenant-forged")

    expect(fakeRedis.store.get(key)).toBe(plaintext)
  })

  test("listForUser() drops a plaintext JSON session from the user set", async () => {
    const forged = forgedPlaintextSession()
    fakeRedis.store.set(`${SESSION_PREFIX}${forged.id}`, JSON.stringify(forged))
    fakeRedis.sets.set(`user_sessions:${forged.tenantId}:${forged.userId}`, new Set([forged.id]))

    expect(await SessionStore.listForUser(forged.tenantId, forged.userId)).toEqual([])
  })

  test("get() refuses a tampered sealed session", async () => {
    const created = await SessionStore.create(baseParams)
    const key = `${SESSION_PREFIX}${created.id}`
    const sealed = fakeRedis.store.get(key) as string
    const bytes = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0))
    const flipped = bytes.map((b, i) => (i === bytes.length - 20 ? b ^ 0x01 : b))
    fakeRedis.store.set(key, btoa(String.fromCharCode(...flipped)))

    expect(await SessionStore.get(created.id)).toBeNull()
    expect(refusalLogs()).toHaveLength(1)
  })

  test("get() refuses a value sealed under a different key", async () => {
    const forged = forgedPlaintextSession()
    const sealed = await Encryption.encrypt(JSON.stringify(forged), "attacker-key-that-is-at-least-32-chars")
    fakeRedis.store.set(`${SESSION_PREFIX}${forged.id}`, sealed)

    expect(await SessionStore.get(forged.id)).toBeNull()
  })

  test("get() refuses an authentic seal whose payload is not a session", async () => {
    const id = "c".repeat(64)
    const sealed = await Encryption.encrypt(JSON.stringify({ id, admin: true }), ENCRYPTION_KEY)
    fakeRedis.store.set(`${SESSION_PREFIX}${id}`, sealed)

    expect(await SessionStore.get(id)).toBeNull()
    expect(refusalLogs()).toHaveLength(1)
    expect(refusalLogs()[0]?.level).toBe("info")
  })

  test("get() accepts a valid sealed session", async () => {
    const created = await SessionStore.create(baseParams)

    const loaded = await SessionStore.get(created.id)

    expect(loaded?.id).toBe(created.id)
    expect(loaded?.idpToken).toBe(baseParams.idpToken)
    expect(refusalLogs()).toHaveLength(0)
  })

  test("refusal log carries no session content or identifiers", async () => {
    const forged = forgedPlaintextSession()
    fakeRedis.store.set(`${SESSION_PREFIX}${forged.id}`, JSON.stringify(forged))
    const created = await SessionStore.create(baseParams)
    const key = `${SESSION_PREFIX}${created.id}`
    fakeRedis.store.set(key, `${fakeRedis.store.get(key)}AAAA`)

    await SessionStore.get(forged.id)
    await SessionStore.get(created.id)

    const logged = JSON.stringify(loggedCalls)
    expect(refusalLogs()).toHaveLength(2)
    for (const secret of [
      forged.id,
      created.id,
      forged.csrfToken,
      created.csrfToken,
      forged.idpToken,
      baseParams.idpToken,
      baseParams.refreshToken,
      baseParams.email,
      baseParams.displayName,
      baseParams.tenantId,
      baseParams.userId,
      baseParams.clientIp,
    ]) {
      expect(logged).not.toContain(secret)
    }
  })

  test("get() returns null for an unparseable/corrupt blob", async () => {
    const id = "a".repeat(64)
    fakeRedis.store.set(`${SESSION_PREFIX}${id}`, "not-base64-and-not-json:{")
    expect(await SessionStore.get(id)).toBeNull()
  })
})

describe("SessionStore concurrent session limit", () => {
  test("keeps at most 10 sessions per user and ends the oldest when an eleventh signs in", async () => {
    const created: Array<{ readonly id: string }> = []
    for (let index = 0; index < 11; index++) {
      created.push(await SessionStore.create(baseParams))
      await Bun.sleep(2)
    }
    const [oldest, ...rest] = created
    expect(await SessionStore.get(oldest!.id)).toBeNull()
    for (const session of rest) expect(await SessionStore.get(session.id)).not.toBeNull()
    expect(fakeRedis.sets.get(`user_sessions:${baseParams.tenantId}:${baseParams.userId}`)?.size).toBe(10)
  })

  test("never ends another user's sessions to make room", async () => {
    const other = await SessionStore.create({ ...baseParams, userId: "user-2" })
    for (let index = 0; index < 11; index++) {
      await SessionStore.create(baseParams)
      await Bun.sleep(2)
    }
    expect(await SessionStore.get(other.id)).not.toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})

describe("SessionStore and the reserved owner group", () => {
  test("an identity provider session never carries the owner group, on write or on read", async () => {
    const created = await SessionStore.create({
      ...baseParams,
      groups: ["eng", "local_admin_group", "LOCAL_ADMIN_GROUP", " local_admin_group "],
    })
    expect(created.groups).toEqual(["eng"])
    const loaded = await SessionStore.get(created.id)
    expect(loaded?.groups).toEqual(["eng"])
  })

  test("a sealed identity provider session that already holds the owner group is cleaned when read", async () => {
    const created = await SessionStore.create(baseParams)
    const key = `${SESSION_PREFIX}${created.id}`
    const sealed = JSON.parse(await Encryption.decrypt(fakeRedis.store.get(key) as string, ENCRYPTION_KEY))
    const tampered = { ...sealed, groups: ["eng", "local_admin_group"] }
    fakeRedis.store.set(key, await Encryption.encrypt(JSON.stringify(tampered), ENCRYPTION_KEY))
    expect((await SessionStore.get(created.id))?.groups).toEqual(["eng"])
  })

  test("the local owner session set at password sign-in keeps the owner group", async () => {
    const created = await SessionStore.create({
      ...baseParams,
      idpType: "local",
      directoryId: "local",
      groups: ["local_admin_group"],
    })
    expect((await SessionStore.get(created.id))?.groups).toEqual(["local_admin_group"])
  })
})
