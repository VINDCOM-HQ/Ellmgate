import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

class FakeRedis {
  static instances: FakeRedis[] = []
  static duplicateCalls = 0
  static shouldFailConnect = false

  status: "wait" | "ready" | "end" = "wait"
  private listeners: Record<string, Array<(...args: unknown[]) => void>> = {}

  constructor(
    public readonly url: string,
    public readonly options: Record<string, unknown> = {},
  ) {
    FakeRedis.instances.push(this)
  }

  on(event: string, cb: (...args: unknown[]) => void): this {
    ;(this.listeners[event] ??= []).push(cb)
    return this
  }

  async connect(): Promise<void> {
    if (FakeRedis.shouldFailConnect) {
      const err = new Error("connection refused")
      for (const cb of this.listeners.error ?? []) cb(err)
      throw err
    }
    this.status = "ready"
    for (const cb of this.listeners.connect ?? []) cb()
  }

  disconnect(_reconnect?: boolean): void {
    this.status = "end"
    for (const cb of this.listeners.end ?? []) cb()
  }

  async quit(): Promise<"OK"> {
    this.status = "end"
    for (const cb of this.listeners.end ?? []) cb()
    return "OK"
  }

  duplicate(): FakeRedis {
    FakeRedis.duplicateCalls += 1
    return new FakeRedis(this.url, this.options)
  }
}

mock.module("ioredis", () => ({ default: FakeRedis }))
mock.module("#runtime-env", () => ({ env: () => ({ REDIS_URL: "rediss://fake-redis:6380" }) }))

const { initRedis, getCommandClient, createSubscriber, shutdownRedis } = await import("./redis")

describe("createSubscriber", () => {
  beforeEach(async () => {
    FakeRedis.instances = []
    FakeRedis.duplicateCalls = 0
    FakeRedis.shouldFailConnect = false
    await shutdownRedis()
  })

  afterEach(async () => {
    await shutdownRedis()
  })

  test("returns a duplicate of the shared command client, not the client itself", async () => {
    await initRedis()
    const command = await getCommandClient()
    const subscriber = await createSubscriber()

    expect(command).not.toBeNull()
    expect(subscriber).not.toBeNull()
    expect(subscriber).not.toBe(command)
    expect(FakeRedis.duplicateCalls).toBe(1)
    expect((subscriber as unknown as FakeRedis).url).toBe((command as unknown as FakeRedis).url)
  })

  test("returns an independent client on every call", async () => {
    await initRedis()
    const first = await createSubscriber()
    const second = await createSubscriber()

    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first).not.toBe(second)
    expect(FakeRedis.duplicateCalls).toBe(2)
  })

  test("closing a created subscriber does not affect the shared command client", async () => {
    await initRedis()
    const command = await getCommandClient()
    const subscriber = await createSubscriber()
    await subscriber!.quit()

    expect((subscriber as unknown as FakeRedis).status).toBe("end")
    expect((command as unknown as FakeRedis).status).toBe("ready")
  })

  test("returns null when Redis is unavailable", async () => {
    FakeRedis.shouldFailConnect = true
    await initRedis()

    const subscriber = await createSubscriber()
    expect(subscriber).toBeNull()
    expect(await getCommandClient()).toBeNull()
  })

  test("initialises Redis lazily on first call, same as getCommandClient", async () => {
    const subscriber = await createSubscriber()
    expect(subscriber).not.toBeNull()
    expect(FakeRedis.instances.length).toBeGreaterThan(0)
  })
})
