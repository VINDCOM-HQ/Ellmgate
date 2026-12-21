import { beforeEach, describe, expect, it, mock } from "bun:test"

const plugin = {
  granted: true,
  answer: "granted" as string,
  focused: true as boolean | Error,
  sent: [] as { title: string; body: string }[],
  asked: 0,
  failSend: false,
}

mock.module("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: async () => plugin.granted,
  requestPermission: async () => {
    plugin.asked += 1
    return plugin.answer
  },
  sendNotification: (options: { title: string; body: string }) => {
    if (plugin.failSend) throw new Error("notification service unavailable")
    plugin.sent.push(options)
  },
}))

mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: async () => {
      if (plugin.focused instanceof Error) throw plugin.focused
      return plugin.focused
    },
  }),
}))

const { notifyWhenUnfocused } = await import("../src/host/background-notify")

beforeEach(() => {
  Object.assign(plugin, { granted: true, answer: "granted", focused: false, sent: [], asked: 0, failSend: false })
})

describe("notifyWhenUnfocused", () => {
  it("raises an OS notification while the window is in the background", async () => {
    await notifyWhenUnfocused("Approval needed", "Fix the build in my-project")
    expect(plugin.sent).toEqual([{ title: "Approval needed", body: "Fix the build in my-project" }])
  })

  it("stays quiet while the window has focus", async () => {
    plugin.focused = true
    await notifyWhenUnfocused("Approval needed", "Fix the build")
    expect(plugin.sent).toEqual([])
  })

  it("asks for permission once and stays quiet when the person refuses", async () => {
    Object.assign(plugin, { granted: false, answer: "denied" })
    await notifyWhenUnfocused("Question", "Which folder?")
    expect(plugin.asked).toBe(1)
    expect(plugin.sent).toEqual([])
  })

  it("falls back to the page's focus when the window cannot be asked", async () => {
    plugin.focused = new Error("window gone")
    const page = globalThis as { document?: { hasFocus: () => boolean } }
    const before = page.document
    page.document = { hasFocus: () => true }
    try {
      await notifyWhenUnfocused("Question", "Which folder?")
    } finally {
      page.document = before
    }
    expect(plugin.sent).toEqual([])
  })

  it("never throws when the OS notification service fails", async () => {
    plugin.failSend = true
    await expect(notifyWhenUnfocused("Question", "Which folder?")).resolves.toBeUndefined()
  })
})
