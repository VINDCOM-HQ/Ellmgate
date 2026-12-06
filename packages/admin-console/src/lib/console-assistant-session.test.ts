import { describe, expect, it } from "bun:test"
import {
  clearConsoleAssistantPersistence,
  consoleAssistantOpenStorageKey,
  consoleAssistantSessionStorageKey,
  readConsoleAssistantOpen,
  readConsoleAssistantSessionId,
  writeConsoleAssistantOpen,
  writeConsoleAssistantSessionId,
} from "./console-assistant-session"

describe("console-assistant-session", () => {
  const tenantId = "tenant-abc"

  it("builds tenant-scoped storage keys", () => {
    expect(consoleAssistantSessionStorageKey(tenantId)).toBe("ellmgate:console-assistant:session:tenant-abc")
    expect(consoleAssistantOpenStorageKey(tenantId)).toBe("ellmgate:console-assistant:open:tenant-abc")
  })

  it("persists session id and open state in sessionStorage", () => {
    const storage = new Map<string, string>()
    const original = globalThis.sessionStorage

    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value)
        },
        removeItem: (key: string) => {
          storage.delete(key)
        },
      },
    })

    try {
      writeConsoleAssistantSessionId(tenantId, "session-123")
      writeConsoleAssistantOpen(tenantId, true)

      expect(readConsoleAssistantSessionId(tenantId)).toBe("session-123")
      expect(readConsoleAssistantOpen(tenantId)).toBe(true)

      clearConsoleAssistantPersistence(tenantId)

      expect(readConsoleAssistantSessionId(tenantId)).toBeNull()
      expect(readConsoleAssistantOpen(tenantId)).toBe(false)
    } finally {
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: original,
      })
    }
  })

  it("keeps open state when restored before persisting the default closed value", () => {
    const storage = new Map<string, string>()
    const original = globalThis.sessionStorage

    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value)
        },
        removeItem: (key: string) => {
          storage.delete(key)
        },
      },
    })

    try {
      writeConsoleAssistantOpen(tenantId, true)

      let assistantOpen = false
      let persistenceReady = false

      if (!persistenceReady) {
        assistantOpen = readConsoleAssistantOpen(tenantId)
        persistenceReady = true
      }

      if (persistenceReady) {
        writeConsoleAssistantOpen(tenantId, assistantOpen)
      }

      expect(assistantOpen).toBe(true)
      expect(readConsoleAssistantOpen(tenantId)).toBe(true)
    } finally {
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: original,
      })
    }
  })
})
