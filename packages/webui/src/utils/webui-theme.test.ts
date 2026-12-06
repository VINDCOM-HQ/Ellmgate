import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  WEBUI_THEME_STORAGE_KEY,
  applyForcedLoginDark,
  isWebuiPreAuthPath,
  restoreWebuiThemeFromStorage,
  seedWebuiDocumentTheme,
} from "./webui-theme"

describe("isWebuiPreAuthPath", () => {
  it("forces dark on login and auth callback", () => {
    expect(isWebuiPreAuthPath("/login")).toBe(true)
    expect(isWebuiPreAuthPath("/login/")).toBe(true)
    expect(isWebuiPreAuthPath("/auth/callback")).toBe(true)
    expect(isWebuiPreAuthPath("/auth/callback/")).toBe(true)
  })

  it("does not treat authenticated app routes as pre-auth", () => {
    expect(isWebuiPreAuthPath("/")).toBe(false)
    expect(isWebuiPreAuthPath("/shared/abc")).toBe(false)
  })
})

describe("applyForcedLoginDark / restoreWebuiThemeFromStorage", () => {
  const store = new Map<string, string>()
  const classSet = new Set<string>()
  const dataset: Record<string, string> = {}

  beforeEach(() => {
    store.clear()
    classSet.clear()
    for (const key of Object.keys(dataset)) delete dataset[key]

    globalThis.localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => store.clear(),
      key: () => null,
      get length() {
        return store.size
      },
    } as Storage

    globalThis.document = {
      documentElement: {
        dataset,
        classList: {
          add: (name: string) => {
            classSet.add(name)
          },
          remove: (name: string) => {
            classSet.delete(name)
          },
          toggle: (name: string, force?: boolean) => {
            const on = force ?? !classSet.has(name)
            if (on) classSet.add(name)
            else classSet.delete(name)
            return on
          },
          contains: (name: string) => classSet.has(name),
        },
        removeAttribute: (name: string) => {
          if (name === "data-webui-theme") delete dataset.webuiTheme
        },
      },
    } as unknown as Document
  })

  afterEach(() => {
    store.clear()
    classSet.clear()
  })

  it("forces dark document theme without mutating stored preference", () => {
    localStorage.setItem(WEBUI_THEME_STORAGE_KEY, "light")
    applyForcedLoginDark()
    expect(document.documentElement.dataset.webuiTheme).toBe("dark")
    expect(document.documentElement.classList.contains("dark")).toBe(true)
    expect(localStorage.getItem(WEBUI_THEME_STORAGE_KEY)).toBe("light")
  })

  it("restores stored theme after forced login dark", () => {
    localStorage.setItem(WEBUI_THEME_STORAGE_KEY, "light")
    applyForcedLoginDark()
    restoreWebuiThemeFromStorage()
    expect(document.documentElement.dataset.webuiTheme).toBe("light")
    expect(document.documentElement.classList.contains("dark")).toBe(false)
  })

  it("seeds forced dark for login path even when storage is light", () => {
    localStorage.setItem(WEBUI_THEME_STORAGE_KEY, "light")
    seedWebuiDocumentTheme("/login")
    expect(document.documentElement.dataset.webuiTheme).toBe("dark")
    expect(document.documentElement.classList.contains("dark")).toBe(true)
    expect(localStorage.getItem(WEBUI_THEME_STORAGE_KEY)).toBe("light")
  })
})
