import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { hostAllowed, tokenMatches } from "../upstream/guard"
import { owns } from "./processes"
import { externalAllowed, postgresAdminUrl } from "./services"
import { freshState, loadState, saveState } from "./state"
import { ENGINE_SIGN_IN_HEADROOM_MS, needsFreshSignIn, signedInOrRefused, withHeadroom } from "./stack"
import { EngineSignInRefused } from "../engine/client"

const dirs: ScratchDir[] = []

function scratchPath(prefix: string): string {
  const dir = createScratchDirSync(prefix)
  dirs.push(dir)
  return dir.path
}
afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

function scratch(): string {
  const dir = scratchPath("cc-stack")
  return dir
}

describe("process ownership", () => {
  it("only claims a process whose command line carries the marker", () => {
    const tracked = { pid: 1, marker: "serve.ts relay" }
    expect(owns(tracked, "bun --no-env-file G:\\repo\\packages\\control-conformance\\src\\stack\\serve.ts relay")).toBe(
      true,
    )
    expect(owns(tracked, "bun serve.ts upstream")).toBe(false)
    expect(owns(tracked, "code.exe --type=renderer")).toBe(false)
    expect(owns(tracked, null)).toBe(false)
  })
})

describe("stack state", () => {
  it("round-trips a fresh state and refuses an unreadable one instead of minting new secrets", () => {
    const dir = scratch()
    const state = freshState({})
    saveState(dir, state)
    expect(loadState(dir)?.secrets.controlToken).toBe(state.secrets.controlToken)
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1 }))
    expect(() => loadState(dir)).toThrow("unreadable")
  })

  it("generates hex secrets that are safe to place in SQL", () => {
    const { secrets } = freshState({})
    for (const value of [secrets.postgresPassword, secrets.consolePassword, secrets.controlToken]) {
      expect(value).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it("uses external Postgres or Redis only in CI or with an explicit opt-in", () => {
    const external = freshState({ CONFORMANCE_POSTGRES_ADMIN_URL: "postgresql://db.internal:5432/postgres" })
    expect(externalAllowed(freshState({}), {})).toBe(true)
    expect(externalAllowed(external, {})).toBe(false)
    expect(externalAllowed(external, { CI: "true" })).toBe(true)
    expect(externalAllowed(external, { CONFORMANCE_ALLOW_EXTERNAL_SERVICES: "1" })).toBe(true)
  })

  it("reaches the throwaway local Postgres as its superuser with the generated password, and an external one as given", () => {
    const state = freshState({})
    const url = new URL(postgresAdminUrl(state))
    expect(url.protocol).toBe("postgresql:")
    expect(url.username).toBe("postgres")
    expect(url.password).toBe(state.secrets.postgresPassword)
    expect(url.host).toBe(`127.0.0.1:${state.ports.postgres}`)
    expect(url.pathname).toBe("/postgres")
    const external = freshState({ CONFORMANCE_POSTGRES_ADMIN_URL: "postgresql://db.internal:5432/postgres" })
    expect(postgresAdminUrl(external)).toBe("postgresql://db.internal:5432/postgres")
  })
})

describe("fake server guards", () => {
  it("compares control tokens without revealing a prefix match", () => {
    expect(tokenMatches("a".repeat(64), "a".repeat(64))).toBe(true)
    expect(tokenMatches("a".repeat(63), "a".repeat(64))).toBe(false)
    expect(tokenMatches(null, "a".repeat(64))).toBe(false)
  })

  it("accepts only loopback Host headers for its own port", () => {
    const request = (host: string) => new Request("http://127.0.0.1:5312/x", { headers: { host } })
    expect(hostAllowed(request("127.0.0.1:5312"), 5312)).toBe(true)
    expect(hostAllowed(request("localhost:5312"), 5312)).toBe(true)
    expect(hostAllowed(request("attacker.example:5312"), 5312)).toBe(false)
    expect(hostAllowed(request("127.0.0.1:5313"), 5312)).toBe(false)
  })
})

describe("an engine sign-in a principal's token cannot complete", () => {
  const caller = { url: "http://127.0.0.1:1", password: "p", workspace: "/w" }
  const refusing = async () => {
    throw new EngineSignInRefused({ status: 401, errorCode: "unauthorized" })
  }

  it("is kept as the principal engine's outcome instead of stopping the case", async () => {
    const principal = { name: "case:tag:member", bearer: async () => "token" }
    expect(await signedInOrRefused(caller, principal, refusing)).toEqual({
      ...caller,
      signInRefusal: { status: 401, errorCode: "unauthorized" },
    })
  })

  it("still fails the owner's sign-in and any other error", async () => {
    const owner = { name: "owner", bearer: async () => "t", forget: () => undefined }
    await expect(signedInOrRefused(caller, owner, refusing)).rejects.toThrow("refused sign-in (401 unauthorized)")
    const principal = { name: "case:tag:member", bearer: async () => "token" }
    await expect(
      signedInOrRefused(caller, principal, async () => {
        throw new Error("the engine is down")
      }),
    ).rejects.toThrow("the engine is down")
  })
})

describe("an engine kept from an earlier case", () => {
  const owner = { name: "owner", bearer: async () => "t", forget: () => undefined }
  const HOUR = 3_600_000
  const launch = (signedInOffsetMs: number, signedInUntilMs: number | null) => ({
    profile: { root: "/r", workspace: "/r/workspace", password: "p", clockFile: "/r/clock", env: {} },
    identity: owner,
    signedInOffsetMs,
    signedInUntilMs,
  })

  it("is signed in again once a clock step moved the stack clock since its sign-in", () => {
    expect(needsFreshSignIn(launch(0, 10 * HOUR), 2 * HOUR, HOUR)).toBe(true)
    expect(needsFreshSignIn(launch(HOUR, 10 * HOUR), 2 * HOUR, HOUR)).toBe(true)
  })

  it("is signed in again before the token it was signed in with runs out", () => {
    expect(needsFreshSignIn(launch(0, HOUR + ENGINE_SIGN_IN_HEADROOM_MS - 1), 0, HOUR)).toBe(true)
    expect(needsFreshSignIn(launch(0, HOUR - 1), 0, HOUR)).toBe(true)
  })

  it("keeps its sign-in while the clock has not moved and its token has room left", () => {
    expect(needsFreshSignIn(launch(0, HOUR + ENGINE_SIGN_IN_HEADROOM_MS + 1), 0, HOUR)).toBe(false)
    expect(needsFreshSignIn(launch(0, null), 0, HOUR)).toBe(false)
    expect(needsFreshSignIn(undefined, 2 * HOUR, HOUR)).toBe(false)
  })
})

function jwtExpiringAt(expMs: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return [part({ alg: "none" }), part({ exp: Math.floor(expMs / 1000) }), "sig"].join(".")
}

describe("the token an engine is signed in with", () => {
  const HOUR = 3_600_000
  it("is renewed first when the held token would run out within the headroom", async () => {
    const soon = jwtExpiringAt(HOUR + 60_000)
    const fresh = jwtExpiringAt(2 * HOUR)
    const handed = withHeadroom(
      { name: "owner", bearer: async () => soon, refreshed: async () => fresh, forget: () => undefined },
      () => HOUR,
    )
    expect(await handed.identity.bearer()).toBe(fresh)
    expect(handed.lastExpiryMs()).toBe(Math.floor((2 * HOUR) / 1000) * 1000)
  })

  it("keeps the held token when it has room left, and a principal's token as it is", async () => {
    const later = jwtExpiringAt(3 * HOUR)
    const kept = withHeadroom(
      { name: "owner", bearer: async () => later, refreshed: async () => "unused", forget: () => undefined },
      () => HOUR,
    )
    expect(await kept.identity.bearer()).toBe(later)
    const soon = jwtExpiringAt(HOUR + 1_000)
    const principal = withHeadroom({ name: "case:tag:member", bearer: async () => soon }, () => HOUR)
    expect(await principal.identity.bearer()).toBe(soon)
  })
})
