import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { posted, registerHost, resetHost, unregisterHost } from "./host.test-support"
import type { ChatState } from "./store"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"

beforeAll(registerHost)
afterEach(resetHost)
afterAll(unregisterHost)

async function header(patch: Partial<ChatState>): Promise<HTMLElement> {
  const { h, render } = await import("preact")
  const { act } = await import("preact/test-utils")
  const { Header } = await import("./header")
  const { initialState } = await import("./store")
  const state: ChatState = { ...initialState, connection: "ready", sessions: [{ id: ROOT, title: "Fix the login redirect" }], ...patch }
  act(() => render(h(Header, { state, onToggleLessons: () => undefined }), document.body))
  return document.body
}

describe("the header session picker", () => {
  it("lists top-level chats with the open one chosen", async () => {
    const root = await header({ activeSessionId: ROOT })
    const select = root.querySelector<HTMLSelectElement>(".eg-select--session select")
    expect(select?.value).toBe(ROOT)
    expect(root.querySelector(".eg-subsession")).toBeNull()
  })

  it("names an open sub-agent session, its parent, and goes back to the parent", async () => {
    const root = await header({
      activeSessionId: CHILD,
      openedSession: { id: CHILD, title: "Explore the auth module", parentId: ROOT, parentTitle: "Fix the login redirect" },
    })
    expect(root.querySelector(".eg-select--session")).toBeNull()
    const crumb = root.querySelector(".eg-subsession")
    expect(crumb?.querySelector(".eg-subsession-title")?.textContent).toBe("Explore the auth module")
    expect(crumb?.querySelector(".eg-subsession-parent")?.textContent).toBe("Sub-agent of Fix the login redirect")
    const back = crumb?.querySelector<HTMLButtonElement>("button")
    expect(back?.getAttribute("aria-label")).toBe("Back to Fix the login redirect")
    back?.click()
    expect(posted).toEqual([{ type: "selectSession", sessionId: ROOT }])
  })

  it("falls back to the listed parent title, then to plain words, and renders titles as text", async () => {
    const listed = await header({ activeSessionId: CHILD, openedSession: { id: CHILD, title: "<b>x</b>", parentId: ROOT } })
    expect(listed.querySelector(".eg-subsession-parent")?.textContent).toBe("Sub-agent of Fix the login redirect")
    expect(listed.querySelector(".eg-subsession-title b")).toBeNull()
    const unknown = await header({
      sessions: [],
      activeSessionId: CHILD,
      openedSession: { id: CHILD, title: "Explore", parentId: "sn_01jcz8k3m5n6p7q8r9s0t00099" },
    })
    expect(unknown.querySelector(".eg-subsession-parent")?.textContent).toBe("Sub-agent of the parent chat")
    expect(unknown.querySelector("button[aria-label='Back to the parent chat']")).not.toBeNull()
  })
})
