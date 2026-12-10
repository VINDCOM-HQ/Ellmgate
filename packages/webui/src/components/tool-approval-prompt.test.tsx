import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { createSignal } from "solid-js"
import type { ToolApprovalDecisionKind, ToolApprovalDecisionResult } from "@/api/gateway-client"
import type { PendingToolApproval } from "@/hooks/gateway-chat-stream"

type PromptModule = typeof import("./tool-approval-prompt")
type SolidWeb = typeof import("solid-js/web")

const registeredHere = !GlobalRegistrator.isRegistered
let prompt: PromptModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  prompt = await import("./tool-approval-prompt")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const APPROVAL: PendingToolApproval = {
  id: "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f",
  sessionId: "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d",
  toolName: "lookup_find",
  serverName: "lookup",
  argumentsSummary: '{"q":"needle"}',
  sessionApproval: true,
  expiresAt: "2026-11-30T12:02:00Z",
}

type Call = { approval: PendingToolApproval; decision: ToolApprovalDecisionKind }

type Deferred = { resolve: (result: ToolApprovalDecisionResult) => void; reject: (error: Error) => void }

function controlledDecider() {
  const calls: Call[] = []
  const pending: Deferred[] = []
  const decide = (approval: PendingToolApproval, decision: ToolApprovalDecisionKind) => {
    calls.push({ approval, decision })
    return new Promise<ToolApprovalDecisionResult>((resolve, reject) => {
      pending.push({ resolve, reject })
    })
  }
  const settle = async (result: ToolApprovalDecisionResult) => {
    pending.shift()?.resolve(result)
    await Promise.resolve()
    await Promise.resolve()
  }
  const fail = async () => {
    pending.shift()?.reject(new Error("network"))
    await Promise.resolve()
    await Promise.resolve()
  }
  return { calls, decide, settle, fail }
}

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

function mount(initial: readonly PendingToolApproval[]) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const [approvals, setApprovals] = createSignal<readonly PendingToolApproval[]>(initial)
  const decider = controlledDecider()
  const dismissed: string[] = []
  const dismiss = (id: string) => {
    dismissed.push(id)
    setApprovals((prev) => prev.filter((approval) => approval.id !== id))
  }
  const dispose = web.render(
    () => <prompt.ToolApprovalPrompts approvals={approvals} decide={decider.decide} dismiss={dismiss} />,
    host,
  )
  disposers.push(dispose)
  const buttons = () => Array.from(host.querySelectorAll("button"))
  const button = (label: string) => buttons().find((candidate) => candidate.textContent?.trim() === label)
  return { host, decider, dismissed, buttons, button, setApprovals }
}

describe("ToolApprovalPrompt", () => {
  it("shows the tool, server and arguments as text", () => {
    const view = mount([{ ...APPROVAL, argumentsSummary: '{"q":"<script>alert(1)</script>"}' }])
    expect(view.host.querySelector("h2")?.textContent).toBe("Allow lookup_find on lookup?")
    const args = view.host.querySelector('[data-testid="tool-approval-arguments"]')
    expect(args?.textContent?.trim()).toBe('{"q":"<script>alert(1)</script>"}')
    expect(view.host.querySelector("script")).toBeNull()
    expect(args?.children.length).toBe(0)
  })

  it("removes direction overrides and control characters from untrusted names and arguments", () => {
    const view = mount([
      { ...APPROVAL, toolName: "lookup‮_find", serverName: "look\u0007up", argumentsSummary: "{\u001b[31m}" },
    ])
    expect(view.host.querySelector("h2")?.textContent).toBe("Allow lookup_find on look up?")
    expect(view.host.querySelector('[data-testid="tool-approval-arguments"]')?.textContent?.trim()).toBe("{}")
  })

  it("offers allow once, allow for this session and deny without a reason field", () => {
    const view = mount([APPROVAL])
    expect(view.buttons().map((candidate) => candidate.textContent?.trim())).toEqual([
      "Deny",
      "Allow for this session",
      "Allow this time",
    ])
  })

  it("says allow for this session covers only this exact call", () => {
    const view = mount([APPROVAL])
    expect(prompt.APPROVAL_SESSION_HINT).toBe(
      "Allow for this session covers only this exact call (this tool with these same arguments) for the rest of this chat.",
    )
    expect(view.host.textContent).toContain(prompt.APPROVAL_SESSION_HINT)
    const hidden = mount([{ ...APPROVAL, id: "a2", sessionApproval: false }])
    expect(hidden.host.textContent).not.toContain(prompt.APPROVAL_SESSION_HINT)
  })

  it("hides allow for this session when the session approval is not offered", () => {
    const view = mount([{ ...APPROVAL, sessionApproval: false }])
    expect(view.button("Allow for this session")).toBeUndefined()
    expect(view.buttons().map((candidate) => candidate.textContent?.trim())).toEqual(["Deny", "Allow this time"])
  })

  for (const [label, decision] of [
    ["Allow this time", "allow_once"],
    ["Allow for this session", "allow_always"],
    ["Deny", "deny"],
  ] as const) {
    it(`sends ${decision} for ${label} and disables the answers while it is sent`, async () => {
      const view = mount([APPROVAL])
      view.button(label)?.click()
      expect(view.decider.calls).toEqual([{ approval: APPROVAL, decision }])
      expect(view.buttons().every((candidate) => candidate.disabled)).toBe(true)
      view.button("Deny")?.click()
      expect(view.decider.calls).toHaveLength(1)
      await view.decider.settle({ ok: true })
      expect(view.buttons().every((candidate) => candidate.disabled)).toBe(true)
    })
  }

  it("drops the prompt and says it is no longer waiting when the gateway answers not pending", async () => {
    const view = mount([APPROVAL])
    view.button("Allow this time")?.click()
    await view.decider.settle({ ok: false, code: "approval_not_pending" })
    expect(view.dismissed).toEqual([APPROVAL.id])
    expect(view.host.querySelector('[data-testid="tool-approval-prompt"]')).toBeNull()
    expect(view.host.querySelector('[data-testid="tool-approval-stale"]')?.textContent).toBe(prompt.APPROVAL_STALE_TEXT)
  })

  it("explains an every-time policy and keeps allow once and deny", async () => {
    const view = mount([APPROVAL])
    view.button("Allow for this session")?.click()
    await view.decider.settle({ ok: false, code: "allow_always_not_permitted" })
    expect(view.host.querySelector('[data-testid="tool-approval-always-refused"]')?.textContent?.trim()).toBe(
      prompt.APPROVAL_ALWAYS_REFUSED_TEXT,
    )
    expect(view.button("Allow for this session")).toBeUndefined()
    expect(view.buttons().map((candidate) => candidate.disabled)).toEqual([false, false])
    view.button("Allow this time")?.click()
    expect(view.decider.calls.map((call) => call.decision)).toEqual(["allow_always", "allow_once"])
  })

  it("lets the person try again when the answer could not be sent", async () => {
    const view = mount([APPROVAL])
    view.button("Deny")?.click()
    await view.decider.fail()
    expect(view.host.querySelector('[data-testid="tool-approval-failed"]')?.textContent?.trim()).toBe(
      prompt.APPROVAL_SEND_FAILED_TEXT,
    )
    expect(view.buttons().every((candidate) => !candidate.disabled)).toBe(true)
  })

  it("renders nothing when no approval is pending", () => {
    const view = mount([])
    expect(view.host.querySelector('[data-testid="tool-approval-prompts"]')).toBeNull()
    view.setApprovals([APPROVAL])
    expect(view.host.querySelectorAll('[data-testid="tool-approval-prompt"]')).toHaveLength(1)
    view.setApprovals([])
    expect(view.host.querySelector('[data-testid="tool-approval-prompts"]')).toBeNull()
  })
})

describe("toolApprovalArguments", () => {
  it("shows the whole arguments summary the gateway sends, up to its own limit", () => {
    const summary = `{"q":"${"a".repeat(1500)}","then":"delete"}`
    expect(prompt.toolApprovalArguments(summary)).toBe(summary)
    const capped = prompt.toolApprovalArguments("x".repeat(3000))
    expect(capped.endsWith("…")).toBe(true)
    expect(capped.length).toBeLessThanOrEqual(prompt.TOOL_APPROVAL_ARGUMENTS_LIMIT + 1)
  })
})
