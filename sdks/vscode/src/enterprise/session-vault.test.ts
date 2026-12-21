import { describe, expect, it } from "bun:test"
import {
  LEGACY_SESSION_SECRET_KEY,
  LEGACY_SESSION_TAG_KEY,
  createSessionVault,
  endHeldSession,
  removeLegacySavedSession,
  settledWithin,
} from "./session-vault"
import type { TokenSet } from "./types"

const TOKENS: TokenSet = { accessToken: "at", refreshToken: "rt", expiresAt: 1_000 }

describe("createSessionVault", () => {
  it("starts empty, as every new extension host does", () => {
    expect(createSessionVault().current()).toBeNull()
  })

  it("keeps a frozen copy, never the caller's object", () => {
    const vault = createSessionVault()
    const source = { ...TOKENS }
    const kept = vault.keep(source)
    source.accessToken = "changed"
    expect(kept).toEqual(TOKENS)
    expect(Object.isFrozen(vault.current())).toBe(true)
  })

  it("does not share a session between two vaults", () => {
    const first = createSessionVault()
    const second = createSessionVault()
    first.keep(TOKENS)
    expect(second.current()).toBeNull()
  })

  it("replaces only the session it was given, so a refresh never revives an ended session", () => {
    const vault = createSessionVault()
    const held = vault.keep(TOKENS)
    vault.forget()
    expect(vault.replace(held, { ...TOKENS, accessToken: "late" })).toBeNull()
    expect(vault.current()).toBeNull()
    const again = vault.keep(TOKENS)
    expect(vault.replace(again, { ...TOKENS, accessToken: "next" })?.accessToken).toBe("next")
  })

  it("forgets and hands back what it held", () => {
    const vault = createSessionVault()
    vault.keep(TOKENS)
    expect(vault.forget()).toEqual(TOKENS)
    expect(vault.current()).toBeNull()
  })
})

describe("endHeldSession", () => {
  it("forgets the session before it revokes the refresh token", async () => {
    const vault = createSessionVault()
    vault.keep(TOKENS)
    const seen: Array<{ token: string; held: TokenSet | null }> = []
    await endHeldSession({
      vault,
      revoke: async (token) => {
        seen.push({ token, held: vault.current() })
        return true
      },
    })
    expect(seen).toEqual([{ token: "rt", held: null }])
  })

  it("forgets without a revocation call where the protocol has none", async () => {
    const vault = createSessionVault()
    vault.keep(TOKENS)
    expect(await endHeldSession({ vault, revoke: null })).toEqual(TOKENS)
    expect(vault.current()).toBeNull()
  })

  it("does not wait past its budget for a console that never answers", async () => {
    const vault = createSessionVault()
    vault.keep(TOKENS)
    const started = Date.now()
    await endHeldSession({ vault, revoke: () => new Promise(() => undefined), budgetMs: 20 })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(vault.current()).toBeNull()
  })

  it("still forgets when revocation fails", async () => {
    const vault = createSessionVault()
    vault.keep(TOKENS)
    await endHeldSession({
      vault,
      revoke: async () => {
        throw new Error("offline")
      },
    })
    expect(vault.current()).toBeNull()
  })

  it("makes no call when nothing is held", async () => {
    const calls: string[] = []
    await endHeldSession({
      vault: createSessionVault(),
      revoke: async (token) => calls.push(token),
    })
    expect(calls).toEqual([])
  })
})

describe("settledWithin", () => {
  it("resolves as soon as the work settles", async () => {
    const done: string[] = []
    await settledWithin(async () => done.push("work"), 5_000)
    expect(done).toEqual(["work"])
  })
})

describe("removeLegacySavedSession", () => {
  it("deletes the saved session and its launch tag left by earlier versions without reading them", async () => {
    const calls: string[] = []
    await removeLegacySavedSession(
      {
        secrets: {
          delete: async (key) => {
            calls.push(`delete ${key}`)
          },
        },
        globalState: {
          update: async (key, value) => {
            calls.push(`update ${key} ${String(value)}`)
          },
        },
      },
      () => calls.push("failure"),
    )
    expect(calls).toEqual([`delete ${LEGACY_SESSION_SECRET_KEY}`, `update ${LEGACY_SESSION_TAG_KEY} undefined`])
  })

  it("reports each failed step and carries on", async () => {
    const failures: string[] = []
    await removeLegacySavedSession(
      {
        secrets: {
          delete: async () => {
            throw new Error("keychain locked")
          },
        },
        globalState: {
          update: () => {
            throw new Error("storage closed")
          },
        },
      },
      (step) => failures.push(step),
    )
    expect(failures).toEqual(["secret", "tag"])
  })
})
