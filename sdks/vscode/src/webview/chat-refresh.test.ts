import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { registerHost, resetHost, unregisterHost } from "./host.test-support"
import type { ChatState } from "./store"
import promptHeader from "../../../../packages/sdk/contract/v1/fixtures/SessionMessage.prompt-header.json"
import promptBlockFrame from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.message.block.changed.json"

const FIRST_SESSION = promptHeader.sessionId
const SECOND_SESSION = "sn_01jcz8k3m5n6p7q8r9s0t00002"

beforeAll(registerHost)
afterEach(resetHost)
afterAll(unregisterHost)

async function mount(node: () => Promise<preact.VNode>): Promise<HTMLElement> {
  const { render } = await import("preact")
  const { act } = await import("preact/test-utils")
  const vnode = await node()
  act(() => render(vnode, document.body))
  return document.body
}

async function deliver(message: unknown): Promise<void> {
  const { act } = await import("preact/test-utils")
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: message }))
  })
}

function userMessage(sessionId: string, text: string) {
  const block = { ...promptBlockFrame.data.block, sessionId, text }
  return { ...promptHeader, sessionId, blocks: [block] }
}

describe("the chat header", () => {
  it("marks the edition so the badge takes its theme tone", async () => {
    const { h } = await import("preact")
    const { Header } = await import("./header")
    const { initialState } = await import("./store")
    const enterprise: ChatState = { ...initialState, mode: "enterprise", connection: "ready" }
    const root = await mount(async () => h(Header, { state: enterprise }))
    const badge = root.querySelector(".eg-mode")
    expect(badge?.getAttribute("data-edition")).toBe("enterprise")
    expect(badge?.textContent).toBe("enterprise")
    expect(root.querySelector(".eg-brand .eg-dot")?.getAttribute("aria-label")).toBe("Connected")
  })
})

describe("the start view", () => {
  it("keeps the hint to one line with a link to the chat guide", async () => {
    const { h } = await import("preact")
    const { StartHero, CHAT_GUIDE_URL } = await import("./start-view")
    const root = await mount(async () => h(StartHero, {}))
    const hint = root.querySelector(".eg-start-hint")
    expect(hint?.textContent).toBe("Ask anything, or select code and run Add Selection to Chat. Chat guide")
    const link = hint?.querySelector("a")
    expect(link?.getAttribute("href")).toBe(CHAT_GUIDE_URL)
    expect(new URL(CHAT_GUIDE_URL).origin).toBe("https://docs.ellmgate.ai")
    expect(link?.textContent).toBe("Chat guide")
  })

  it("enters the session failure card gently", async () => {
    const { h } = await import("preact")
    const { TranscriptUnavailable } = await import("./start-view")
    const root = await mount(async () => h(TranscriptUnavailable, { sessionId: "sn_1" }))
    expect(root.querySelector(".eg-failure-wrap")?.classList.contains("eg-view-enter")).toBe(true)
  })
})

describe("changing the session view", () => {
  async function openChat(): Promise<HTMLElement> {
    const { h } = await import("preact")
    const { App } = await import("./app")
    const root = await mount(async () => h(App, {}))
    await deliver({ type: "panel.initialised", mode: "community", licenseBlocked: false })
    await deliver({ type: "connection.status.changed", state: "ready" })
    return root
  }

  it("enters a fresh transcript when another session opens, not when the same one reloads", async () => {
    const root = await openChat()
    await deliver({ type: "session.loaded", activeId: FIRST_SESSION, messages: [userMessage(FIRST_SESSION, "first")] })
    const first = root.querySelector(".eg-transcript")
    expect(first?.classList.contains("eg-view-enter")).toBe(true)
    expect(first?.textContent).toContain("first")

    await deliver({ type: "session.loaded", activeId: FIRST_SESSION, messages: [userMessage(FIRST_SESSION, "first again")] })
    expect(root.querySelector(".eg-transcript")).toBe(first)

    await deliver({ type: "session.loaded", activeId: SECOND_SESSION, messages: [userMessage(SECOND_SESSION, "second")] })
    const second = root.querySelector(".eg-transcript")
    expect(second).not.toBe(first)
    expect(second?.classList.contains("eg-view-enter")).toBe(true)
    expect(second?.textContent).toContain("second")
  })
})
