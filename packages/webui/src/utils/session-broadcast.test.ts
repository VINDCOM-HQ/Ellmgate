import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { SessionBroadcastMessage, createSessionBroadcast, type SessionBroadcast } from "./session-broadcast"

type Listener = (ev: MessageEvent<unknown>) => void

class FakeChannel {
  static readonly instances: FakeChannel[] = []
  readonly listeners = new Set<Listener>()
  readonly sent: unknown[] = []
  closed = false

  constructor(readonly name: string) {
    FakeChannel.instances.push(this)
  }

  postMessage(data: unknown): void {
    this.sent.push(data)
    for (const peer of FakeChannel.instances) {
      if (peer === this || peer.closed || peer.name !== this.name) continue
      for (const listener of peer.listeners) listener(new MessageEvent("message", { data }))
    }
  }

  addEventListener(_type: "message", listener: Listener): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: "message", listener: Listener): void {
    this.listeners.delete(listener)
  }

  close(): void {
    this.closed = true
  }

  deliver(data: unknown): void {
    for (const listener of this.listeners) listener(new MessageEvent("message", { data }))
  }
}

const realChannel = globalThis.BroadcastChannel
const opened: SessionBroadcast[] = []

function open(scope: string): SessionBroadcast {
  const broadcast = createSessionBroadcast(scope)
  opened.push(broadcast)
  return broadcast
}

beforeEach(() => {
  FakeChannel.instances.length = 0
  Object.defineProperty(globalThis, "BroadcastChannel", { value: FakeChannel, configurable: true, writable: true })
})

afterEach(() => {
  for (const broadcast of opened.splice(0)) broadcast.close()
  Object.defineProperty(globalThis, "BroadcastChannel", { value: realChannel, configurable: true, writable: true })
})

describe("SessionBroadcastMessage", () => {
  it("accepts the session and folder list kinds", () => {
    expect(SessionBroadcastMessage.safeParse({ kind: "session.list.changed", scope: "u1", origin: "o" }).success).toBe(
      true,
    )
    expect(SessionBroadcastMessage.safeParse({ kind: "folder.list.changed", scope: "u1", origin: "o" }).success).toBe(
      true,
    )
  })

  it("rejects the retired kebab kinds, unknown fields and missing fields", () => {
    expect(SessionBroadcastMessage.safeParse({ kind: "sessions-changed", scope: "u1", origin: "o" }).success).toBe(
      false,
    )
    expect(SessionBroadcastMessage.safeParse({ kind: "session-deleted", scope: "u1", origin: "o" }).success).toBe(false)
    expect(
      SessionBroadcastMessage.safeParse({ kind: "session.list.changed", scope: "u1", origin: "o", extra: 1 }).success,
    ).toBe(false)
    expect(SessionBroadcastMessage.safeParse({ kind: "session.list.changed", scope: "u1" }).success).toBe(false)
    expect(SessionBroadcastMessage.safeParse({ kind: "session.list.changed", scope: "", origin: "o" }).success).toBe(
      false,
    )
  })
})

describe("createSessionBroadcast", () => {
  it("delivers each kind to the matching handler in another view of the same scope", () => {
    const sender = open("user-1")
    const receiver = open("user-1")
    const seen: string[] = []
    receiver.listen({
      "session.list.changed": () => seen.push("sessions"),
      "folder.list.changed": () => seen.push("folders"),
    })

    sender.notify("session.list.changed")
    sender.notify("folder.list.changed")

    expect(seen).toEqual(["sessions", "folders"])
  })

  it("posts the validated wire shape", () => {
    const sender = open("user-1")
    sender.notify("folder.list.changed")
    const posted = FakeChannel.instances[0]?.sent[0]
    const parsed = SessionBroadcastMessage.parse(posted)
    expect(parsed.kind).toBe("folder.list.changed")
    expect(parsed.scope).toBe("user-1")
  })

  it("ignores its own messages and messages for another scope", () => {
    const sender = open("user-1")
    const otherScope = open("user-2")
    let senderHits = 0
    let otherHits = 0
    sender.listen({ "session.list.changed": () => senderHits++ })
    otherScope.listen({ "session.list.changed": () => otherHits++ })

    sender.notify("session.list.changed")

    expect(senderHits).toBe(0)
    expect(otherHits).toBe(0)
  })

  it("drops malformed and retired payloads", () => {
    const receiver = open("user-1")
    let hits = 0
    receiver.listen({ "session.list.changed": () => hits++, "folder.list.changed": () => hits++ })
    const channel = FakeChannel.instances[0]
    channel?.deliver(null)
    channel?.deliver("session.list.changed")
    channel?.deliver({ kind: "sessions-changed", scope: "user-1", origin: "peer" })
    channel?.deliver({ kind: "session.list.changed", scope: "user-1" })
    channel?.deliver({ kind: "session.list.changed", scope: "user-1", origin: "peer", extra: true })

    expect(hits).toBe(0)
  })

  it("stops delivering after unsubscribe", () => {
    const sender = open("user-1")
    const receiver = open("user-1")
    let hits = 0
    const stop = receiver.listen({ "folder.list.changed": () => hits++ })
    stop()
    sender.notify("folder.list.changed")
    expect(hits).toBe(0)
  })

  it("is inert where BroadcastChannel is unavailable", () => {
    Object.defineProperty(globalThis, "BroadcastChannel", { value: undefined, configurable: true, writable: true })
    const broadcast = open("user-1")
    expect(() => broadcast.notify("session.list.changed")).not.toThrow()
    expect(() => broadcast.listen({ "session.list.changed": () => {} })()).not.toThrow()
  })
})
