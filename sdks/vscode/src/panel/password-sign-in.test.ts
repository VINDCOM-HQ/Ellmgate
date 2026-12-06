import { describe, expect, it } from "bun:test"
import type { CommunitySignIn } from "../enterprise/community-sign-in"
import type { PanelSignIn } from "../enterprise/panel-sign-in"
import { PasswordSignIn } from "./password-sign-in"

const SESSION = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz"
const TOKENS = { accessToken: "at", refreshToken: "rt", expiresAt: 1_000 }

const CONFIG: CommunitySignIn.Config = {
  issuer: "https://console.example",
  clientId: "ellmgate-vscode",
  scopes: ["openid"],
  allowLoopbackHttp: false,
}

type Calls = { password: PanelSignIn.Credentials[]; change: PanelSignIn.PasswordChange[] }

function flow(replies: readonly PanelSignIn.Reply[]): { calls: Calls; flow: PasswordSignIn.Flow } {
  const queue = [...replies]
  const calls: Calls = { password: [], change: [] }
  const next = async () => {
    const reply = queue.shift()
    if (!reply) throw new Error("no reply")
    return reply
  }
  return {
    calls,
    flow: {
      password: async (_config, credentials) => {
        calls.password.push(credentials)
        return next()
      },
      newPassword: async (_config, change) => {
        calls.change.push(change)
        return next()
      },
    },
  }
}

describe("PasswordSignIn", () => {
  it("hands back the tokens when the password is accepted", async () => {
    const run = flow([{ kind: "signed_in", tokens: TOKENS }])
    const session = new PasswordSignIn(run.flow)
    expect(await session.password(CONFIG, "member@corp.example", "pw")).toEqual({ kind: "signed_in", tokens: TOKENS })
  })

  it("posts the next step to the panel without the server session", async () => {
    const run = flow([{ kind: "password_change", authSession: SESSION, notice: { code: "password_change_required" } }])
    const session = new PasswordSignIn(run.flow)
    const outcome = await session.password(CONFIG, "member@corp.example", "pw")
    expect(outcome).toEqual({
      kind: "step",
      message: { type: "sign_in.step", step: "password_change", notice: { code: "password_change_required" } },
    })
    expect(JSON.stringify(outcome)).not.toContain(SESSION)
  })

  it("sends the new password with the session the host kept", async () => {
    const run = flow([
      { kind: "password_change", authSession: SESSION, notice: { code: "password_change_required" } },
      { kind: "signed_in", tokens: TOKENS },
    ])
    const session = new PasswordSignIn(run.flow)
    await session.password(CONFIG, "member@corp.example", "pw")
    expect(await session.newPassword(CONFIG, "a new pass phrase")).toEqual({ kind: "signed_in", tokens: TOKENS })
    expect(run.calls.change).toEqual([{ authSession: SESSION, newPassword: "a new pass phrase" }])
  })

  it("asks for the credentials again when a new password arrives with no change pending", async () => {
    const run = flow([])
    const session = new PasswordSignIn(run.flow)
    expect(await session.newPassword(CONFIG, "a new pass phrase")).toEqual({
      kind: "step",
      message: { type: "sign_in.step", step: "credentials", notice: { code: "session_expired" } },
    })
    expect(run.calls.change).toEqual([])
  })

  it("forgets the server session when the sign-in starts over", async () => {
    const run = flow([{ kind: "password_change", authSession: SESSION, notice: { code: "password_change_required" } }])
    const session = new PasswordSignIn(run.flow)
    await session.password(CONFIG, "member@corp.example", "pw")
    session.reset()
    expect(await session.newPassword(CONFIG, "a new pass phrase")).toEqual({
      kind: "step",
      message: { type: "sign_in.step", step: "credentials", notice: { code: "session_expired" } },
    })
    expect(run.calls.change).toEqual([])
  })

  it("forgets the server session once the flow goes back to the credentials", async () => {
    const run = flow([
      { kind: "password_change", authSession: SESSION, notice: { code: "password_change_required" } },
      { kind: "credentials", notice: { code: "session_expired" } },
    ])
    const session = new PasswordSignIn(run.flow)
    await session.password(CONFIG, "member@corp.example", "pw")
    await session.newPassword(CONFIG, "a new pass phrase")
    expect(await session.newPassword(CONFIG, "again")).toEqual({
      kind: "step",
      message: { type: "sign_in.step", step: "credentials", notice: { code: "session_expired" } },
    })
    expect(run.calls.change).toHaveLength(1)
  })
})
