import { describe, expect, test } from "bun:test"
import {
  applyWebviewTheme,
  currentDesktopWindow,
  invokeWindowAction,
  isInteractiveTarget,
  isWindowControl,
} from "./desktop-window"

describe("titlebar window bridge", () => {
  test("returns nothing without a desktop bridge", () => {
    expect(currentDesktopWindow({})).toBeUndefined()
  })

  test("returns the current desktop window when available", () => {
    const win = { toggleMaximize: async () => undefined }
    expect(currentDesktopWindow({ __TAURI__: { window: { getCurrentWindow: () => win } } })).toBe(win)
  })

  test("maps the colour scheme onto the webview theme", async () => {
    const applied: Array<string | null | undefined> = []
    const host = (scheme?: string) => ({
      __TAURI__: {
        webviewWindow: {
          getCurrentWebviewWindow: () => ({
            setTheme: async (value?: string | null) => {
              applied.push(value)
              if (scheme === "fail") throw new Error("nope")
            },
          }),
        },
      },
    })
    applyWebviewTheme("dark", host())
    applyWebviewTheme("system", host())
    applyWebviewTheme("light", host("fail"))
    applyWebviewTheme("dark", {})
    await Promise.resolve()
    expect(applied).toEqual(["dark", null, "light"])
  })
})

describe("titlebar targets", () => {
  test("treats controls and editable content as interactive", () => {
    const button = document.createElement("button")
    const inner = document.createElement("span")
    button.appendChild(inner)
    const plain = document.createElement("div")
    expect(isInteractiveTarget(inner)).toBe(true)
    expect(isInteractiveTarget(plain)).toBe(false)
    expect(isInteractiveTarget(null)).toBe(false)
  })

  test("detects the native window control strip", () => {
    const strip = document.createElement("div")
    strip.setAttribute("data-window-chrome", "")
    const child = document.createElement("span")
    strip.appendChild(child)
    expect(isWindowControl(child)).toBe(true)
    expect(isWindowControl(document.createElement("div"))).toBe(false)
  })
})

describe("invokeWindowAction", () => {
  test("reports false when there is no desktop window or no such action", () => {
    expect(invokeWindowAction("startDragging", {})).toBe(false)
    expect(invokeWindowAction("startDragging", { __TAURI__: { window: { getCurrentWindow: () => ({}) } } })).toBe(false)
  })

  test("calls the action on the window itself and swallows rejections", async () => {
    const calls: unknown[] = []
    const win = {
      toggleMaximize(this: unknown) {
        calls.push(this)
        return Promise.reject(new Error("denied"))
      },
    }
    const host = { __TAURI__: { window: { getCurrentWindow: () => win } } }
    expect(invokeWindowAction("toggleMaximize", host)).toBe(true)
    await Promise.resolve()
    expect(calls).toEqual([win])
  })
})
