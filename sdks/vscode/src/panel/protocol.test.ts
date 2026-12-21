import { describe, it, expect } from "bun:test"
import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { agentColorOf, parseHostMessage, parseWebviewMessage, SIGN_IN_LIMITS } from "./protocol"

describe("parseWebviewMessage", () => {
  it("accepts webviewReady", () => {
    expect(parseWebviewMessage({ type: "webviewReady" })).toEqual({ type: "webviewReady" })
  })

  it("defaults submitPrompt context to an empty array", () => {
    const parsed = parseWebviewMessage({ type: "submitPrompt", text: "hi" })
    expect(parsed).toEqual({ type: "submitPrompt", text: "hi", context: [], attachments: [] })
  })

  it("accepts submitPrompt with context refs", () => {
    const parsed = parseWebviewMessage({
      type: "submitPrompt",
      text: "explain",
      context: [{ path: "src/a.ts", startLine: 3, endLine: 8 }],
    })
    expect(parsed?.type).toBe("submitPrompt")
  })

  it("accepts a valid submitShell with an optional agent", () => {
    expect(parseWebviewMessage({ type: "submitShell", command: "echo hi" })).toEqual({
      type: "submitShell",
      command: "echo hi",
    })
    expect(parseWebviewMessage({ type: "submitShell", command: "ls", agent: "build" })).toEqual({
      type: "submitShell",
      command: "ls",
      agent: "build",
    })
  })

  it("rejects submitShell with an empty command", () => {
    expect(parseWebviewMessage({ type: "submitShell", command: "" })).toBeUndefined()
  })

  it("accepts a valid permissionReply", () => {
    const parsed = parseWebviewMessage({ type: "permissionReply", requestId: "ap_1", reply: "allow_once" })
    expect(parsed).toEqual({ type: "permissionReply", requestId: "ap_1", reply: "allow_once" })
    expect(parseWebviewMessage({ type: "permissionReply", requestId: "ap_1", reply: "once" })).toBeUndefined()
  })

  it("rejects an unknown reply value", () => {
    expect(parseWebviewMessage({ type: "permissionReply", requestId: "req_1", reply: "maybe" })).toBeUndefined()
  })

  it("accepts the in-panel password sign-in with a trimmed email", () => {
    expect(
      parseWebviewMessage({ type: "signIn.password", email: " member@corp.example ", password: "pass phrase" }),
    ).toEqual({ type: "signIn.password", email: "member@corp.example", password: "pass phrase" })
    expect(parseWebviewMessage({ type: "signIn.newPassword", password: "a new pass phrase" })).toEqual({
      type: "signIn.newPassword",
      password: "a new pass phrase",
    })
  })

  it("refuses a sign-in with a malformed email, an empty or oversized password, or a null byte", () => {
    expect(parseWebviewMessage({ type: "signIn.password", email: "nobody", password: "x" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "signIn.password", email: "a@example.com", password: "" })).toBeUndefined()
    expect(
      parseWebviewMessage({ type: "signIn.password", email: "a@example.com", password: "a\u0000b" }),
    ).toBeUndefined()
    expect(
      parseWebviewMessage({ type: "signIn.password", email: "a@example.com", password: "x".repeat(1025) }),
    ).toBeUndefined()
    expect(parseWebviewMessage({ type: "signIn.newPassword", password: "" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "signIn.newPassword", password: "a\u0000b" })).toBeUndefined()
  })

  it("rejects an unknown message type", () => {
    expect(parseWebviewMessage({ type: "definitelyNotAMessage" })).toBeUndefined()
  })

  it("rejects non-object input", () => {
    expect(parseWebviewMessage("nope")).toBeUndefined()
    expect(parseWebviewMessage(null)).toBeUndefined()
  })
})

describe("parseHostMessage", () => {
  const frame = {
    event: "session.turn.finished",
    workspace: "/work/my repo",
    data: { sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001" },
  }

  it("accepts every message the host sends", () => {
    const messages = [
      { type: "panel.initialised", mode: "enterprise", licenseBlocked: false, user: { email: "dev@example.com" } },
      { type: "connection.status.changed", state: "ready" },
      { type: "connection.status.changed", state: "failed", code: "agent_start_failed" },
      {
        type: "session.list.changed",
        sessions: [{ id: "sn_01jcz8k3m5n6p7q8r9s0t00001", title: "Fix", updated: "1970-01-01T00:00:00.001Z" }],
      },
      { type: "agent.list.changed", agents: [{ name: "build", isDefault: true }] },
      { type: "session.loaded", messages: [], activeId: "sn_01jcz8k3m5n6p7q8r9s0t00001" },
      { type: "session.reset" },
      { type: "engine.event.received", frame },
      { type: "context.added", context: { path: "src/a.ts", startLine: 2 } },
      { type: "license.changed", licenseBlocked: true, blockedReason: "license_expired" },
      { type: "sign_in.required", method: "password" },
      { type: "sign_in.required", method: "browser" },
      { type: "sign_in.step", step: "credentials", notice: { code: "invalid_credentials" } },
      { type: "sign_in.step", step: "credentials", notice: { code: "rate_limited", retryAfterSeconds: 30 } },
      { type: "sign_in.step", step: "password_change", notice: { code: "password_change_required" } },
      { type: "sign_in.step", step: "password_change", notice: { code: "invalid_new_password", rule: "Use 12+." } },
      { type: "sign_in.started" },
      { type: "sign_in.completed" },
      { type: "sign_in.failed", code: "sign_in_incomplete" },
      { type: "panel.operation.failed", code: "request_failed" },
      { type: "panel.operation.failed", code: "session_load_failed", sessionId: "ses_01jcz8k3m5n6p7q8r9s0t00001" },
    ]
    for (const message of messages) expect(parseHostMessage(message)).toEqual(message)
  })

  it("carries the licence block as a closed code, never text", () => {
    expect(
      parseHostMessage({ type: "license.changed", licenseBlocked: true, blockedReason: "Expired" }),
    ).toBeUndefined()
    expect(
      parseHostMessage({
        type: "panel.initialised",
        mode: "enterprise",
        licenseBlocked: true,
        blockedReason: "Expired",
      }),
    ).toBeUndefined()
  })

  it("refuses an unknown type, a missing field and an engine frame for an unknown event", () => {
    expect(parseHostMessage({ type: "definitelyNotAMessage" })).toBeUndefined()
    expect(parseHostMessage({ type: "connection.status.changed", state: "sleeping" })).toBeUndefined()
    expect(parseHostMessage({ type: "panel.operation.failed" })).toBeUndefined()
    expect(
      parseHostMessage({ type: "engine.event.received", frame: { ...frame, event: "session.unknown" } }),
    ).toBeUndefined()
  })

  it("carries an agent colour only as a six digit hex colour", () => {
    const listed = (color: unknown) =>
      parseHostMessage({ type: "agent.list.changed", agents: [{ name: "build", color }] })
    expect(listed("#0fA9c3")).toEqual({ type: "agent.list.changed", agents: [{ name: "build", color: "#0fA9c3" }] })
    for (const hostile of ["#0fa", "0fa9c3", "#0fa9c3;background:url(x)", "red", "var(--primary)", 0x0fa9c3]) {
      expect(listed(hostile)).toBeUndefined()
    }
  })

  it("reads an agent colour without throwing on hostile input", () => {
    expect(agentColorOf("#ABCDEF")).toBe("#ABCDEF")
    expect([undefined, null, "", "#abcdeg", "#abcdef\n", "expression(alert(1))"].map(agentColorOf)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })

  it("uses the same sign-in limits as the authorization challenge client", () => {
    expect(SIGN_IN_LIMITS).toEqual({
      email: AuthorizationChallenge.MAX_EMAIL_LENGTH,
      password: AuthorizationChallenge.MAX_PASSWORD_INPUT_LENGTH,
      passwordRule: AuthorizationChallenge.MAX_DESCRIPTION_LENGTH,
    })
  })

  it("carries a password rule as long as the server may send", () => {
    const rule = "r".repeat(512)
    expect(
      parseHostMessage({
        type: "sign_in.step",
        step: "password_change",
        notice: { code: "invalid_new_password", rule },
      }),
    ).toEqual({ type: "sign_in.step", step: "password_change", notice: { code: "invalid_new_password", rule } })
    expect(
      parseHostMessage({
        type: "sign_in.step",
        step: "password_change",
        notice: { code: "invalid_new_password", rule: `${rule}r` },
      }),
    ).toBeUndefined()
  })

  it("refuses free-text failures and the retired camelCase kinds", () => {
    expect(parseHostMessage({ type: "panel.operation.failed", code: "something_new" })).toBeUndefined()
    expect(parseHostMessage({ type: "panel.operation.failed", message: "Prompt failed" })).toBeUndefined()
    expect(parseHostMessage({ type: "sign_in.failed", message: "Sign-in failed" })).toBeUndefined()
    expect(
      parseHostMessage({ type: "sign_in.step", step: "credentials", notice: { code: "Invalid credentials." } }),
    ).toBeUndefined()
    expect(
      parseHostMessage({
        type: "sign_in.step",
        step: "credentials",
        authSession: "secret",
        notice: { code: "refused" },
      }),
    ).toEqual({ type: "sign_in.step", step: "credentials", notice: { code: "refused" } })
    expect(parseHostMessage({ type: "sign_in.required" })).toBeUndefined()
    expect(
      parseHostMessage({ type: "sign_in.required", method: "password", adminConsoleUrl: "https://c.example" }),
    ).toEqual({ type: "sign_in.required", method: "password" })
    expect(parseHostMessage({ type: "connection.status.changed", state: "failed", reason: "boom" })).toEqual({
      type: "connection.status.changed",
      state: "failed",
    })
    for (const retired of ["init", "connectionStatus", "sessionLoaded", "licenseChanged", "loginPending", "error"]) {
      expect(parseHostMessage({ type: retired })).toBeUndefined()
    }
    expect(parseHostMessage("init")).toBeUndefined()
    expect(parseHostMessage(null)).toBeUndefined()
  })
})

describe("attachment messages", () => {
  const attachment = {
    fileName: "notes.md",
    mediaType: "text/markdown",
    dataUrl: "data:text/markdown;base64,IyBub3Rlcw==",
    size: 7,
  }

  it("carries attachments on a prompt", () => {
    const parsed = parseWebviewMessage({ type: "submitPrompt", text: "read", attachments: [attachment] })
    expect(parsed?.type === "submitPrompt" && parsed.attachments).toEqual([attachment])
  })

  it("refuses more attachments than the gateway accepts or a data URL of another type", () => {
    const eleven = Array.from({ length: 11 }, () => attachment)
    expect(parseWebviewMessage({ type: "submitPrompt", text: "read", attachments: eleven })).toBeUndefined()
    const mismatched = { ...attachment, mediaType: "image/png" }
    expect(parseWebviewMessage({ type: "submitPrompt", text: "read", attachments: [mismatched] })).toBeUndefined()
  })

  it("accepts the attach button and dropped explorer files", () => {
    expect(parseWebviewMessage({ type: "pickAttachments" })).toEqual({ type: "pickAttachments" })
    expect(parseWebviewMessage({ type: "attachUris", uris: ["file:///repo/a.ts"] })).toEqual({
      type: "attachUris",
      uris: ["file:///repo/a.ts"],
    })
    expect(parseWebviewMessage({ type: "attachUris", uris: [] })).toBeUndefined()
  })

  it("delivers added and refused attachments to the webview", () => {
    expect(parseHostMessage({ type: "attachments.added", attachments: [attachment] })?.type).toBe("attachments.added")
    expect(parseHostMessage({ type: "attachments.refused", message: "Too large." })).toEqual({
      type: "attachments.refused",
      message: "Too large.",
    })
  })
})

describe("persona harness messages", () => {
  const LESSON = "lsn_0123456789abcdef"
  const SESSION = "sn_01jcz8k3m5n6p7q8r9s0t00001"

  it("carries the improve action, lesson decisions and the lessons list from the webview", () => {
    expect(parseWebviewMessage({ type: "improvement.start", text: "Fix it", agent: "build" })).toEqual({
      type: "improvement.start", text: "Fix it", agent: "build", context: [], attachments: [],
    })
    expect(parseWebviewMessage({ type: "lesson.decide", lessonId: LESSON, decision: "keep" })?.type).toBe("lesson.decide")
    expect(parseWebviewMessage({ type: "lesson.decide", lessonId: LESSON, decision: "maybe" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "lesson.decide", lessonId: "../x", decision: "keep" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "lessons.load" })).toEqual({ type: "lessons.load" })
    expect(parseWebviewMessage({ type: "lesson.delete", lessonId: LESSON })?.type).toBe("lesson.delete")
    expect(parseWebviewMessage({ type: "lessons.clear" })).toEqual({ type: "lessons.clear" })
  })

  it("delivers the sub-agent tree, cost, lesson outcomes and the improvement refusal to the webview", () => {
    const usage = { own: { costUsd: 0, tokens: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } }
    expect(parseHostMessage({ type: "session.agents.loaded", sessionId: SESSION, runs: [], usage: null })?.type)
      .toBe("session.agents.loaded")
    expect(parseHostMessage({ type: "session.agents.loaded", sessionId: SESSION, usage })).toBeUndefined()
    const earlier = {
      resultId: "tr_01jcz8k3m5n6p7q8r9s0t00101", sessionId: SESSION, event: "before_finish", action: "run_script",
      name: "lint", outcome: "passed", createdAt: "2026-12-18T01:30:00.000Z",
    }
    expect(parseHostMessage({ type: "trigger.results.loaded", sessionId: SESSION, results: [earlier] })?.type)
      .toBe("trigger.results.loaded")
    expect(parseHostMessage({ type: "trigger.results.loaded", sessionId: SESSION, results: [{ ...earlier, createdAt: 1 }] }))
      .toBeUndefined()
    expect(parseHostMessage({ type: "trigger.results.loaded", sessionId: SESSION, results: [{ ...earlier, resultId: undefined }] }))
      .toBeUndefined()
    expect(parseHostMessage({ type: "trigger.results.loaded", sessionId: SESSION, results: Array(201).fill(earlier) }))
      .toBeUndefined()
    const offered = parseHostMessage({ type: "agent.list.changed", agents: [{ name: "build", improvementOffered: true }] })
    expect(offered?.type === "agent.list.changed" && offered.agents[0].improvementOffered).toBe(true)
    const opened = { id: SESSION, title: "Explore", parentId: SESSION, parentTitle: "Fix it" }
    expect(parseHostMessage({ type: "session.agents.loaded", sessionId: SESSION, opened })?.type).toBe("session.agents.loaded")
    expect(parseHostMessage({ type: "session.agents.loaded", sessionId: SESSION, opened: { ...opened, parentId: "../x" } }))
      .toBeUndefined()
    expect(parseHostMessage({ type: "lesson.decision.finished", lessonId: LESSON, decision: "discard", success: true })?.type)
      .toBe("lesson.decision.finished")
    expect(parseHostMessage({ type: "lessons.loaded", lessons: [] })?.type).toBe("lessons.loaded")
    expect(parseHostMessage({ type: "panel.operation.failed", code: "improvement_unavailable" })?.type)
      .toBe("panel.operation.failed")
    expect(parseHostMessage({ type: "panel.operation.failed", code: "lessons_failed" })?.type).toBe("panel.operation.failed")
  })
})
