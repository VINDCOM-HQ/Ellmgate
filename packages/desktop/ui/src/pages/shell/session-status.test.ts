import { describe, expect, test } from "bun:test"
import type { ApprovalRequest, MessageBlock, SessionMessage } from "@ellmgate-ai/sdk"
import { awaitsPermission, isBusyStatus, lastUserAgent, promptText, sessionIndicator } from "./session-status"

const quiet = { working: false, recoverable: false, permission: false, error: false, unseen: false }

describe("sessionIndicator", () => {
  test("is idle with nothing to show", () => {
    expect(sessionIndicator(quiet)).toBe("idle")
  })

  test("follows the documented precedence", () => {
    expect(sessionIndicator({ ...quiet, working: true, unseen: true })).toBe("working")
    expect(sessionIndicator({ ...quiet, recoverable: true, permission: true })).toBe("recoverable")
    expect(sessionIndicator({ ...quiet, permission: true, error: true })).toBe("permission")
    expect(sessionIndicator({ ...quiet, error: true, unseen: true })).toBe("error")
    expect(sessionIndicator({ ...quiet, unseen: true })).toBe("unseen")
  })
})

describe("session status helpers", () => {
  test("detects pending approvals on the session or its children", () => {
    const pending = [{ id: "p" }] as unknown as ApprovalRequest[]
    expect(awaitsPermission({ s: pending }, "s")).toBe(true)
    expect(awaitsPermission({ c: pending }, "s", ["c"])).toBe(true)
    expect(awaitsPermission({ s: [] }, "s", ["c"])).toBe(false)
    expect(awaitsPermission(undefined, "s")).toBe(false)
  })

  test("treats busy and retrying as working", () => {
    expect(isBusyStatus("busy")).toBe(true)
    expect(isBusyStatus("retrying")).toBe(true)
    expect(isBusyStatus("retry")).toBe(false)
    expect(isBusyStatus("idle")).toBe(false)
    expect(isBusyStatus(undefined)).toBe(false)
  })

  test("finds the agent of the latest user message", () => {
    const messages = [
      { role: "user", agent: "plan" },
      { role: "assistant" },
      { role: "user", agent: "build" },
      { role: "assistant" },
    ] as unknown as SessionMessage[]
    expect(lastUserAgent(messages)).toBe("build")
    expect(lastUserAgent(undefined)).toBeUndefined()
  })

  test("labels a prompt by its first real text block", () => {
    const blocks = [
      { type: "text", text: "hidden", synthetic: true },
      { type: "tool_call" },
      { type: "text", text: "visible" },
    ] as unknown as MessageBlock[]
    expect(promptText(blocks)).toBe("visible")
    expect(promptText(undefined)).toBeUndefined()
  })
})
