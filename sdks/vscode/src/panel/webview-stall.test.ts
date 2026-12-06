import { describe, expect, it } from "bun:test"
import { WebviewStall } from "./webview-stall"

type Seen = { readonly shown: string[][]; readonly ran: string[] }

function deps(signInPending: boolean, choice: WebviewStall.Action | undefined): WebviewStall.Deps & Seen {
  const shown: string[][] = []
  const ran: string[] = []
  return {
    shown,
    ran,
    signInPending: () => signInPending,
    show: async (message, ...actions) => {
      shown.push([message, ...actions])
      return choice
    },
    signIn: async () => {
      ran.push("signIn")
    },
    reload: async () => {
      ran.push("reload")
    },
    openGuide: async (url) => {
      ran.push(`guide:${url}`)
    },
  }
}

describe("WebviewStall", () => {
  it("names the likely fix: reload, then clear VS Code's Service Worker cache", () => {
    expect(WebviewStall.MESSAGE).toContain("Reload the window")
    expect(WebviewStall.MESSAGE).toContain("Service Worker")
    expect(WebviewStall.MESSAGE).toContain("close every VS Code window")
    expect(WebviewStall.LOG_LINE).toContain("Service Worker")
  })

  it("offers sign-in first while sign-in is waiting", async () => {
    const seen = deps(true, undefined)
    await WebviewStall.notify(seen)
    expect(seen.shown).toEqual([[WebviewStall.MESSAGE, "Sign In", "Reload Window", "How to Fix"]])
    expect(seen.ran).toEqual([])
  })

  it("leaves sign-in out once signed in", async () => {
    const seen = deps(false, undefined)
    await WebviewStall.notify(seen)
    expect(seen.shown[0]?.slice(1)).toEqual(["Reload Window", "How to Fix"])
  })

  it("runs the chosen action", async () => {
    const signIn = deps(true, WebviewStall.SIGN_IN)
    await WebviewStall.notify(signIn)
    expect(signIn.ran).toEqual(["signIn"])

    const reload = deps(true, WebviewStall.RELOAD)
    await WebviewStall.notify(reload)
    expect(reload.ran).toEqual(["reload"])

    const guide = deps(false, WebviewStall.HOW_TO_FIX)
    await WebviewStall.notify(guide)
    expect(guide.ran).toEqual([`guide:${WebviewStall.TROUBLESHOOTING_URL}`])
  })

  it("links the troubleshooting section on the public docs site", () => {
    const url = new URL(WebviewStall.TROUBLESHOOTING_URL)
    expect(url.origin).toBe("https://docs.ellmgate.ai")
    expect(url.pathname).toBe("/vscode/troubleshooting/")
    expect(url.hash).toBe("#the-chat-stays-blank")
  })
})
