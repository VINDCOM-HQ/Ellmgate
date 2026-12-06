import { describe, expect, it } from "bun:test"
import { defaultServerUrlHooks } from "../src/default-server-url"

function fakeCommands() {
  const saved: Array<string | null> = []
  return {
    saved,
    commands: {
      readSavedServerUrl: async () => "http://127.0.0.1:4096",
      saveServerUrl: async (url: string | null) => {
        saved.push(url)
        return null
      },
    },
  }
}

describe("default server URL platform hooks", () => {
  it("offers no saved-server controls in a release build", () => {
    const { commands } = fakeCommands()
    const platform = defaultServerUrlHooks(false, commands)
    expect(platform.getDefaultServerUrl).toBeUndefined()
    expect(platform.setDefaultServerUrl).toBeUndefined()
  })

  it("keeps the saved-server controls in a development build", async () => {
    const { commands, saved } = fakeCommands()
    const platform = defaultServerUrlHooks(true, commands)
    expect(await platform.getDefaultServerUrl?.()).toBe("http://127.0.0.1:4096")
    await platform.setDefaultServerUrl?.("http://127.0.0.1:5000")
    expect(saved).toEqual(["http://127.0.0.1:5000"])
  })

  it("treats an unreadable saved server as none", async () => {
    const platform = defaultServerUrlHooks(true, {
      readSavedServerUrl: async () => {
        throw new Error("store unavailable")
      },
      saveServerUrl: async () => null,
    })
    expect(await platform.getDefaultServerUrl?.()).toBeNull()
  })
})
