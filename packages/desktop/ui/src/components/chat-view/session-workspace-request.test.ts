import { describe, expect, test } from "bun:test"
import type { ToolCallBlock } from "@ellmgate-ai/sdk"
import { previewAddress, workspaceRequest } from "./session-workspace-request"

const SESSION = "ses_active"
const TSTAMP = "2026-11-17T01:30:00.000Z"
const TOOL: ToolCallBlock = {
  type: "tool_call",
  id: "blk_view",
  order: 0,
  sessionId: SESSION,
  messageId: "msg_reply",
  callId: "call_view",
  toolName: "session_view",
  executor: "engine",
  progress: { status: "succeeded", input: { view: "terminal" }, startedAt: TSTAMP, endedAt: TSTAMP, output: "", title: "Terminal" },
}

describe("session workspace requests", () => {
  test("only reacts to successful engine tool calls for the active chat", () => {
    expect(workspaceRequest(TOOL, SESSION)).toEqual({ view: "terminal" })
    expect(workspaceRequest({ ...TOOL, progress: { ...TOOL.progress, input: { view: "text" } } }, SESSION)).toBeUndefined()
    expect(workspaceRequest({ ...TOOL, executor: "gateway" }, SESSION)).toBeUndefined()
    expect(workspaceRequest({ ...TOOL, toolName: "read" }, SESSION)).toBeUndefined()
    expect(workspaceRequest(TOOL, "ses_other")).toBeUndefined()
    expect(workspaceRequest(TOOL)).toBeUndefined()
    expect(workspaceRequest({ ...TOOL, progress: { status: "queued", input: { view: "text" }, rawInput: "" } }, SESSION)).toBeUndefined()
  })

  test("accepts a capture or inspection request without an address", () => {
    for (const action of ["capture", "inspect"] as const) {
      expect(workspaceRequest({ ...TOOL, progress: { ...TOOL.progress, input: { view: "browser", action } } }, SESSION))
        .toEqual({ view: "browser", action })
    }
    for (const input of [{ view: "browser", action: "click" }, { view: "terminal", action: "capture" },
      { view: "browser", action: "capture", url: "https://example.com/" }]) {
      expect(workspaceRequest({ ...TOOL, progress: { ...TOOL.progress, input } }, SESSION)).toBeUndefined()
    }
  })

  test("suggests public websites and local development addresses", () => {
    const request = (url: string) => ({
      ...TOOL,
      progress: { ...TOOL.progress, input: { view: "browser", url } },
    })
    expect(workspaceRequest(request("http://127.0.0.1:5173/ui"), SESSION))
      .toEqual({ view: "browser", address: "http://127.0.0.1:5173/ui" })
    expect(workspaceRequest(request("https://example.com/help"), SESSION))
      .toEqual({ view: "browser", address: "https://example.com/help" })
    expect(previewAddress("https://[::1]:9443/ui")).toBe("https://[::1]:9443/ui")
    expect(previewAddress("http://localhost:5173/")).toBe("http://localhost:5173/")
    for (const url of [
      "http://localhost/", "http://127.0.0.1:80", "http://127.0.0.1:0",
      "http://127.0.0.1:5173@example.test", "http://0x7f000001:5173", "file:///tmp/test",
    ]) {
      expect(workspaceRequest(request(url), SESSION)).toBeUndefined()
    }
  })
})
