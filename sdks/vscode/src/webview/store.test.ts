import { describe, it, expect } from "bun:test"
import { parseEventData } from "../panel/engine-events"
import { messagePageFrom } from "../panel/agent-wire"
import { parseHostMessage } from "../panel/protocol"
import {
  bootScreen, reduce, initialState, hasUnsupportedAttachments, sendBlocked, visibleQuestion, COMPACTED_NOTICE, type ChatState,
} from "./store"
import { apply, frame, textBlock, toolBlock } from "./store.test-support"
import contextPolicyFixtures from "../../../../packages/platform-core/src/schemas/context-policy-fixtures.json"
import promptHeader from "../../../../packages/sdk/contract/v1/fixtures/SessionMessage.prompt-header.json"
import replyFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.message.changed.json"
import promptBlockFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.message.block.changed.json"

describe("transcript for a prompt without a model override", () => {
  const prompt = { ...promptHeader, model: { providerId: "", modelId: "" } }
  const promptBlock = promptBlockFrame.data.block
  const reply = replyFrame.data.message
  const replyBlock = { ...promptBlock, id: "bk_01jcz8k3m5n6p7q8r9s0t00002", messageId: reply.id, text: "Fixed it." }
  const expected = [
    { id: prompt.id, role: "user", parts: [{ text: promptBlock.text }] },
    { id: reply.id, role: "assistant", parts: [{ text: replyBlock.text }] },
  ]

  it("shows the prompt as a user message before the streaming reply", () => {
    const frames = [
      { ...replyFrame, data: { message: prompt } },
      promptBlockFrame,
      replyFrame,
      { ...promptBlockFrame, data: { block: replyBlock } },
    ]
    let state = reduce(initialState, { kind: "submit" })
    for (const data of frames) {
      const frame = parseEventData(JSON.stringify(data))
      const message = parseHostMessage({ type: "engine.event.received", frame })
      if (message) state = reduce(state, { kind: "host", message })
    }
    expect(state.messages).toMatchObject(expected)
  })

  it("restores the same conversation when loading an existing transcript", () => {
    const page = messagePageFrom({
      data: [
        { ...reply, blocks: [replyBlock] },
        { ...prompt, blocks: [promptBlock] },
      ],
      nextCursor: null,
    })
    const message = parseHostMessage({ type: "session.loaded", messages: page?.data, activeId: prompt.sessionId })
    const state = message ? reduce(initialState, { kind: "host", message }) : initialState
    expect(state.messages).toMatchObject(expected)
  })
})

describe("reduce — control messages", () => {
  it("init sets mode, license and user", () => {
    const next = apply(initialState, {
      type: "panel.initialised",
      mode: "enterprise",
      licenseBlocked: false,
      user: { email: "a@b.c", name: "A" },
    })
    expect(next.mode).toBe("enterprise")
    expect(next.user?.email).toBe("a@b.c")
  })

  it("connection.status.changed failed stops streaming and shows fixed text for the code", () => {
    const streaming = { ...initialState, streaming: true }
    const next = apply(streaming, { type: "connection.status.changed", state: "failed", code: "agent_start_failed" })
    expect(next.connection).toBe("failed")
    expect(next.streaming).toBe(false)
    expect(next.connectionReason).toBe("the agent could not be started")
  })

  it("sign_in.failed shows the fixed text for its code", () => {
    const next = apply({ ...initialState, loginPending: true }, { type: "sign_in.failed", code: "sign_in_incomplete" })
    expect(next.loginPending).toBe(false)
    expect(next.loginError).toBe("Sign-in did not complete. Try again.")
  })

  it("sign_in.required opens the form for the method the console uses", () => {
    const next = apply(initialState, {
      type: "sign_in.required",
      method: "password",
    })
    expect(next.loginRequired).toBe(true)
    expect(next.loginMethod).toBe("password")
    expect(next.loginStep).toBe("credentials")
    expect(next.loginError).toBeUndefined()
  })

  it("sign_in.step stops the spinner and shows the fixed text for its notice", () => {
    const pending = { ...initialState, loginRequired: true, loginPending: true }
    const refused = apply(pending, {
      type: "sign_in.step",
      step: "credentials",
      notice: { code: "invalid_credentials" },
    })
    expect(refused.loginPending).toBe(false)
    expect(refused.loginStep).toBe("credentials")
    expect(refused.loginError).toBe("Invalid credentials.")
    expect(refused.loginNotice).toBeUndefined()

    const limited = apply(pending, {
      type: "sign_in.step",
      step: "credentials",
      notice: { code: "rate_limited", retryAfterSeconds: 30 },
    })
    expect(limited.loginError).toBe("Too many attempts. Try again in 30 seconds.")
  })

  it("sign_in.step for a forced change shows guidance as a notice and a rule breach as an error", () => {
    const pending = { ...initialState, loginRequired: true, loginPending: true }
    const change = apply(pending, {
      type: "sign_in.step",
      step: "password_change",
      notice: { code: "password_change_required" },
    })
    expect(change.loginStep).toBe("password_change")
    expect(change.loginNotice).toBe("Choose a new password to finish signing in.")
    expect(change.loginError).toBeUndefined()

    const rule = apply(change, {
      type: "sign_in.step",
      step: "password_change",
      notice: { code: "invalid_new_password", rule: "Use at least 12 characters." },
    })
    expect(rule.loginError).toBe("Use at least 12 characters.")
  })

  it("sign_in.completed closes the sign-in card and forgets its messages", () => {
    const signingIn = {
      ...initialState,
      loginRequired: true,
      loginPending: true,
      loginStep: "password_change" as const,
      loginNotice: "Choose a new password to finish signing in.",
      loginError: "Use at least 12 characters.",
    }
    const next = apply(signingIn, { type: "sign_in.completed" })
    expect(next.loginRequired).toBe(false)
    expect(next.loginPending).toBe(false)
    expect(next.loginStep).toBe("credentials")
    expect(next.loginNotice).toBeUndefined()
    expect(next.loginError).toBeUndefined()
  })

  it("keeps the sign-in form when the engine connection changes", () => {
    const signingIn = [
      { type: "connection.status.changed", state: "starting" },
      { type: "connection.status.changed", state: "ready" },
      { type: "sign_in.required", method: "password" },
      { type: "panel.initialised", mode: "community", licenseBlocked: false },
    ].reduce(apply, initialState)
    for (const state of ["ready", "restarting", "starting", "failed"] as const) {
      const next = apply(signingIn, { type: "connection.status.changed", state })
      expect(next.loginRequired).toBe(true)
      expect(next.loginMethod).toBe("password")
      expect(bootScreen(next)).toBe("chat")
    }
  })

  it("shows the sign-in form whichever order the boot messages arrive in", () => {
    const orders = [
      ["starting", "required", "initialised", "ready"],
      ["starting", "ready", "required", "initialised"],
      ["required", "initialised", "starting", "ready"],
    ]
    const messages = new Map<string, unknown>([
      ["starting", { type: "connection.status.changed", state: "starting" }],
      ["ready", { type: "connection.status.changed", state: "ready" }],
      ["required", { type: "sign_in.required", method: "browser" }],
      ["initialised", { type: "panel.initialised", mode: "enterprise", licenseBlocked: false }],
    ])
    for (const order of orders) {
      const state = order.map((name) => messages.get(name)).reduce(apply, initialState)
      expect(state.loginRequired).toBe(true)
      expect(state.loginMethod).toBe("browser")
    }
  })

  it("stops the sign-in spinner when the engine connection fails", () => {
    const pending = { ...initialState, loginRequired: true, loginPending: true }
    expect(apply(pending, { type: "connection.status.changed", state: "failed" }).loginPending).toBe(false)
    expect(apply(pending, { type: "connection.status.changed", state: "ready" }).loginPending).toBe(true)
  })

  it("submit starts streaming and clears context", () => {
    const withContext = { ...initialState, context: [{ path: "a.ts" }], error: "old" }
    const next = reduce(withContext, { kind: "submit" })
    expect(next.streaming).toBe(true)
    expect(next.context).toEqual([])
    expect(next.error).toBeUndefined()
  })

  it("panel.operation.failed stops streaming and shows the fixed text for its code", () => {
    const next = apply({ ...initialState, streaming: true }, { type: "panel.operation.failed", code: "request_failed" })
    expect(next.error).toBe("The request failed. Try again.")
    expect(next.streaming).toBe(false)
  })

  it("a session that cannot be opened replaces the transcript with a failure card for that session", () => {
    const withMessages = {
      ...initialState,
      activeSessionId: "ses_a",
      messages: [{ id: "m1", role: "user" as const, parts: [] }],
    }
    const next = apply(withMessages, {
      type: "panel.operation.failed",
      code: "session_load_failed",
      sessionId: "ses_b",
    })
    expect(next.transcriptFailed).toBe(true)
    expect(next.failedSessionId).toBe("ses_b")
    expect(next.activeSessionId).toBe("ses_b")
    expect(next.messages).toEqual([])
    expect(next.error).toBeUndefined()
  })

  it("a failed reload of the open session keeps its transcript and shows a toast", () => {
    const withMessages = {
      ...initialState,
      activeSessionId: "ses_a",
      messages: [{ id: "m1", role: "user" as const, parts: [] }],
    }
    const next = apply(withMessages, {
      type: "panel.operation.failed",
      code: "session_load_failed",
      sessionId: "ses_a",
    })
    expect(next.transcriptFailed).toBe(false)
    expect(next.messages).toHaveLength(1)
    expect(next.error).toBe("The session could not be loaded.")
  })

  it("loading or resetting a session clears the failure card", () => {
    const failed = { ...initialState, transcriptFailed: true, failedSessionId: "ses_b" }
    const loaded = apply(failed, { type: "session.loaded", activeId: "ses_new", messages: [] })
    expect(loaded.transcriptFailed).toBe(false)
    expect(loaded.failedSessionId).toBeUndefined()
    expect(apply(failed, { type: "session.reset" }).transcriptFailed).toBe(false)
  })

  it("starts a new transcript view only when a different session opens", () => {
    const opened = apply(initialState, { type: "session.loaded", activeId: "ses_a", messages: [] })
    expect(opened.transcriptView).toBe(initialState.transcriptView + 1)
    const reloaded = apply(opened, { type: "session.loaded", activeId: "ses_a", messages: [] })
    expect(reloaded.transcriptView).toBe(opened.transcriptView)
    const unnamed = apply(opened, { type: "session.loaded", messages: [] })
    expect(unnamed.transcriptView).toBe(opened.transcriptView)
    const switched = apply(reloaded, { type: "session.loaded", activeId: "ses_b", messages: [] })
    expect(switched.transcriptView).toBe(opened.transcriptView + 1)
  })

  it("a prompt cannot be sent into a session that failed to open", () => {
    const failed = { ...initialState, transcriptFailed: true, failedSessionId: "ses_b" }
    expect(reduce(failed, { kind: "submit" })).toBe(failed)
  })

  it("session.reset clears messages", () => {
    const withMessages = { ...initialState, messages: [{ id: "m1", role: "user" as const, parts: [] }] }
    const next = apply(withMessages, { type: "session.reset" })
    expect(next.messages).toEqual([])
  })

  it("sessions sets the list and active id", () => {
    const next = apply(initialState, {
      type: "session.list.changed",
      sessions: [
        { id: "s1", title: "One" },
        { id: "s2", title: "Two" },
      ],
      activeId: "s2",
    })
    expect(next.sessions).toHaveLength(2)
    expect(next.activeSessionId).toBe("s2")
  })

  it("agents sets the list and defaults selection to the first entry", () => {
    const next = apply(initialState, {
      type: "agent.list.changed",
      agents: [{ name: "build" }, { name: "plan", description: "Plans the work" }],
    })
    expect(next.agents).toHaveLength(2)
    expect(next.selectedAgent).toBe("build")
  })

  it("agents preserves an existing selection that is still present", () => {
    const withSelection = { ...initialState, selectedAgent: "plan" }
    const next = apply(withSelection, {
      type: "agent.list.changed",
      agents: [{ name: "build" }, { name: "plan" }],
    })
    expect(next.selectedAgent).toBe("plan")
  })

  it("agents falls back to the first entry when the current selection disappears", () => {
    const withSelection = { ...initialState, selectedAgent: "bob" }
    const next = apply(withSelection, {
      type: "agent.list.changed",
      agents: [{ name: "build" }, { name: "plan" }],
    })
    expect(next.selectedAgent).toBe("build")
  })

  it("selectAgent sets the active agent", () => {
    const next = reduce(initialState, { kind: "selectAgent", agent: "plan" })
    expect(next.selectedAgent).toBe("plan")
  })

  it("agents prefers the console default agent", () => {
    const next = apply(initialState, {
      type: "agent.list.changed",
      agents: [{ name: "review", isDefault: true }, { name: "build" }],
    })
    expect(next.selectedAgent).toBe("review")
  })

  it("sessionLoaded rebuilds the transcript from v1 messages, ordering blocks by order", () => {
    const next = apply(initialState, {
      type: "session.loaded",
      activeId: "sn_7",
      messages: [
        {
          id: "mg_2",
          sessionId: "sn_7",
          role: "assistant",
          order: 2,
          blocks: [
            { id: "bk_4", messageId: "mg_2", order: 4, type: "text", text: "hello" },
            {
              id: "bk_3",
              messageId: "mg_2",
              order: 3,
              type: "tool_call",
              toolName: "edit",
              callId: "tc_1",
              progress: { status: "succeeded", title: "edit a.ts", output: "ok", input: {} },
            },
            { id: "bk_5", messageId: "mg_2", order: 5, type: "step_finished" },
          ],
        },
        {
          id: "mg_1",
          sessionId: "sn_7",
          role: "user",
          order: 1,
          blocks: [{ id: "bk_1", messageId: "mg_1", order: 1, type: "text", text: "hi" }],
        },
      ],
    })
    expect(next.activeSessionId).toBe("sn_7")
    expect(next.messages.map((message) => message.id)).toEqual(["mg_1", "mg_2"])
    expect(next.messages[0].role).toBe("user")
    expect(next.messages[0].parts[0]).toMatchObject({ kind: "text", text: "hi" })
    expect(next.messages[1].parts.map((part) => part.id)).toEqual(["bk_3", "bk_4"])
    expect(next.messages[1].parts[0].tool).toMatchObject({ name: "edit", status: "completed", output: "ok" })
  })

  it("contextAdded dedupes and removeContext removes", () => {
    let state = apply(initialState, { type: "context.added", context: { path: "a.ts", startLine: 1, endLine: 2 } })
    state = apply(state, { type: "context.added", context: { path: "a.ts", startLine: 1, endLine: 2 } })
    expect(state.context).toHaveLength(1)
    const removed = reduce(state, { kind: "removeContext", index: 0 })
    expect(removed.context).toHaveLength(0)
  })
})

describe("reduce — engine events", () => {
  it("adds a user message then a streaming text block", () => {
    let state = apply(
      initialState,
      frame("message.changed", { message: { id: "mg_1", sessionId: "sn_1", role: "user", order: 1 } }),
    )
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0].role).toBe("user")

    state = apply(state, frame("message.block.changed", { block: textBlock("bk_1", "mg_1", 1, "he"), textDelta: "he" }))
    expect(state.messages[0].parts[0]).toMatchObject({ kind: "text", text: "he" })

    state = apply(state, frame("message.block.changed", { block: textBlock("bk_1", "mg_1", 1, "hello") }))
    expect(state.messages[0].parts).toHaveLength(1)
    expect(state.messages[0].parts[0].text).toBe("hello")
  })

  it("keeps blocks in store order whatever order they arrive in", () => {
    let state = apply(initialState, frame("message.block.changed", { block: textBlock("bk_2", "mg_1", 2, "b") }))
    state = apply(state, frame("message.block.changed", { block: textBlock("bk_1", "mg_1", 1, "a") }))
    expect(state.messages[0].parts.map((part) => part.text)).toEqual(["a", "b"])
  })

  it("keeps messages in store order once the message frame arrives after its blocks", () => {
    let state = apply(initialState, frame("message.block.changed", { block: textBlock("bk_9", "mg_2", 1, "reply") }))
    state = apply(
      state,
      frame("message.changed", { message: { id: "mg_1", sessionId: "sn_1", role: "user", order: 1 } }),
    )
    state = apply(
      state,
      frame("message.changed", { message: { id: "mg_2", sessionId: "sn_1", role: "assistant", order: 2 } }),
    )
    expect(state.messages.map((message) => message.id)).toEqual(["mg_1", "mg_2"])
  })

  it("creates a message shell when a block arrives first", () => {
    const state = apply(initialState, frame("message.block.changed", { block: textBlock("bk_1", "mg_9", 1, "x") }))
    expect(state.messages[0].id).toBe("mg_9")
    expect(state.messages[0].role).toBe("assistant")
  })

  it("maps tool call blocks with their progress", () => {
    const state = apply(
      initialState,
      frame("message.block.changed", { block: toolBlock("edit", "running", "sn_1", { title: "edit a.ts" }) }),
    )
    expect(state.messages[0].parts[0].kind).toBe("tool")
    expect(state.messages[0].parts[0].tool).toMatchObject({ name: "edit", status: "running", title: "edit a.ts" })
  })

  it("captures the failure code, feedback and text on a failed tool call", () => {
    const state = apply(
      initialState,
      frame("message.block.changed", {
        block: toolBlock("bash", "failed", "sn_1", {
          errorMessage: "The user rejected permission",
          failure: "permission_rejected",
          feedback: "not now",
        }),
      }),
    )
    expect(state.messages[0].parts[0].tool).toMatchObject({
      status: "error",
      error: "The user rejected permission",
      failure: "permission_rejected",
      feedback: "not now",
    })
  })

  it("removes a deleted block and a deleted message", () => {
    let state = apply(initialState, frame("message.block.changed", { block: textBlock("bk_1", "mg_1", 1, "x") }))
    state = apply(state, frame("message.block.deleted", { sessionId: "sn_1", messageId: "mg_1", blockId: "bk_1" }))
    expect(state.messages[0].parts).toEqual([])
    state = apply(state, frame("message.deleted", { sessionId: "sn_1", messageId: "mg_1" }))
    expect(state.messages).toHaveLength(0)
  })

  it("ignores events for another session than the one open", () => {
    const open = { ...initialState, activeSessionId: "sn_1" }
    const next = apply(
      open,
      frame("message.block.changed", { block: { ...textBlock("bk_1", "mg_1", 1, "x"), sessionId: "sn_other" } }),
    )
    expect(next.messages).toEqual([])
  })

  it("session.turn.finished stops streaming", () => {
    const next = apply({ ...initialState, streaming: true }, frame("session.turn.finished", { sessionId: "sn_1" }))
    expect(next.streaming).toBe(false)
  })

  it("approval.requested and approval.resolved toggle awaitingPermission", () => {
    let state = apply(
      initialState,
      frame("approval.requested", {
        approval: {
          id: "ap_1",
          sessionId: "sn_1",
          permission: "edit",
          patterns: [],
          metadata: { mcp: false, severity: "normal", sessionApproval: false },
          alwaysPatterns: [],
        },
      }),
    )
    expect(state.awaitingPermission).toBe(true)
    state = apply(state, frame("approval.resolved", { sessionId: "sn_1", approvalId: "ap_1", decision: "allow_once" }))
    expect(state.awaitingPermission).toBe(false)
  })

  it("ignores the retired event names", () => {
    const streaming = { ...initialState, streaming: true }
    expect(apply(streaming, frame("session.idle", {})).streaming).toBe(true)
    expect(apply(initialState, frame("permission.asked", { id: "x" })).awaitingPermission).toBe(false)
  })
})

describe("secret pre-flight warning", () => {
  it("session.secret.detected surfaces the panel's own notice without becoming an error", () => {
    const next = apply(
      initialState,
      frame("session.secret.detected", {
        sessionId: "sn_1",
        reason: "findings",
        findings: [{ kind: "detected_secret", severity: "critical", line: 4, occurrences: 1 }],
      }),
    )
    expect(next.notice).toBe("Check this message: a possible secret or restricted text was found on line 4.")
    expect(next.error).toBeUndefined()
  })

  it("session.dlp.redacted surfaces a counted notice the same way a local finding does", () => {
    const next = apply(initialState, frame("session.dlp.redacted", { sessionId: "sn_1", redactionCount: 2 }))
    expect(next.notice).toBe("2 sensitive values were redacted by policy before this reached the model.")
    expect(next.error).toBeUndefined()
  })

  it("an unreadable policy has its own notice", () => {
    const next = apply(
      initialState,
      frame("session.secret.detected", { sessionId: "sn_1", reason: "policy_unreadable", findings: [], blocked: true }),
    )
    expect(next.notice).toBe("The security policy could not be read, so this message was not sent.")
  })

  it("an event with no findings leaves the notice alone rather than blanking it", () => {
    const seeded = { ...initialState, notice: "kept" }
    const next = apply(
      seeded,
      frame("session.secret.detected", { sessionId: "sn_1", reason: "findings", findings: [] }),
    )
    expect(next.notice).toBe("kept")
  })
})

describe("dismissing a banner", () => {
  it("clears a secret notice as well as an error", () => {
    const seeded = { ...initialState, error: "boom", notice: "Possible secret in this message: X (line 1)." }
    const next = reduce(seeded, { kind: "dismissError" })
    expect(next.error).toBeUndefined()
    expect(next.notice).toBeUndefined()
  })
})

describe("context compaction and turn failures", () => {
  const failed = (error: Record<string, unknown>) => frame("session.turn.failed", { sessionId: "sn_1", error })

  it("uses the shared compacted wording", () => {
    expect(COMPACTED_NOTICE).toBe(contextPolicyFixtures.messages.compacted)
  })

  it("session.context.compacted shows the notice in the notice slot", () => {
    const seeded = { ...initialState, notice: "older notice" }
    const next = apply(seeded, frame("session.context.compacted", { sessionId: "sn_1" }))
    expect(next.notice).toBe(contextPolicyFixtures.messages.compacted)
    expect(next.error).toBeUndefined()
  })

  it("session.turn.failed renders the engine's overflow message", () => {
    const message = `${contextPolicyFixtures.messages.overflowAutoOff} Run /compact to summarise it now.`
    const next = apply({ ...initialState, streaming: true }, failed({ code: "context_length_exceeded", message }))
    expect(next.error).toBe(message)
    expect(next.streaming).toBe(false)
  })

  it("session.turn.failed renders the quota limit name and reset", () => {
    const message =
      'Usage limit reached: the "Team cap" token limit has been exceeded. It resets at 2026-08-30 00:00 UTC.'
    const next = apply(
      { ...initialState, streaming: true },
      failed({ code: "quota_exceeded", message, retryable: false, details: { limit: { name: "Team cap" } } }),
    )
    expect(next.error).toBe(message)
    expect(next.streaming).toBe(false)
  })

  it("session.turn.failed explains an unavailable device key by its reason, not the generic text", () => {
    const signature = apply(
      { ...initialState, streaming: true },
      failed({
        code: "device_key_unavailable",
        message: "engine text",
        details: { reason: "helper_signature_rejected" },
      }),
    )
    expect(signature.streaming).toBe(false)
    expect(signature.error).toContain("keychain helper isn't signed by your organisation's release identity")
    const unknown = apply(initialState, failed({ code: "device_key_unavailable", message: "x" }))
    expect(unknown.error).toContain("device's key is unavailable")
  })

  it("session.turn.failed renders an account suspension", () => {
    const suspendedMessage = "Your account has been suspended by your organisation."
    const next = apply(
      { ...initialState, streaming: true },
      failed({ code: "account_suspended", message: suspendedMessage, retryable: false }),
    )
    expect(next.error).toBe(suspendedMessage)
    const fallback = apply(initialState, failed({ code: "account_suspended", message: "" }))
    expect(fallback.error).toBe(suspendedMessage)
  })
})
