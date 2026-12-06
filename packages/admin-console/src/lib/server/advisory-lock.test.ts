import { describe, expect, it, mock } from "bun:test"

const liveDatabaseUrl = process.env.OBSERVABILITY_TEST_DATABASE_URL
const TEST_LOCK_KEY = 7_340_219_001

const { default: postgres } = await import("postgres")
const { drizzle } = await import("drizzle-orm/postgres-js")
const client = liveDatabaseUrl ? postgres(liveDatabaseUrl, { max: 4 }) : null

mock.module("#db", () => ({
  db: () => {
    if (!client) throw new Error("no test database")
    return drizzle(client)
  },
}))

const { readLockAcquired, withAdvisoryXactLock } = await import("./advisory-lock")

describe("readLockAcquired", () => {
  it("reads the locked column", () => {
    expect(readLockAcquired([{ locked: true }])).toBe(true)
    expect(readLockAcquired([{ locked: false }])).toBe(false)
    expect(readLockAcquired([])).toBe(false)
    expect(readLockAcquired(null)).toBe(false)
  })
})

describe.skipIf(!liveDatabaseUrl)("withAdvisoryXactLock against Postgres", () => {
  it("lets only one replica run at a time and releases on completion", async () => {
    let release: () => void = () => {}
    let holding: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const lockHeld = new Promise<void>((resolve) => {
      holding = resolve
    })
    const holder = withAdvisoryXactLock(TEST_LOCK_KEY, async () => {
      holding()
      await gate
    })
    await lockHeld
    let secondRan = false
    const second = await withAdvisoryXactLock(TEST_LOCK_KEY, async () => {
      secondRan = true
    })
    expect(second).toBe(false)
    expect(secondRan).toBe(false)
    release()
    expect(await holder).toBe(true)
    expect(await withAdvisoryXactLock(TEST_LOCK_KEY, async () => {})).toBe(true)
    await client?.end()
  })
})
