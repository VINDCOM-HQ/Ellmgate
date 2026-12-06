import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { resolvePluginNamesForSend } from "./composer-plugin-names"

describe("resolvePluginNamesForSend", () => {
  it("attaches the plugin a slash command invoked, in admin casing", () => {
    expect(resolvePluginNamesForSend(["weather"], ["Weather", "Jira"])).toEqual(["Weather"])
  })

  it("drops plugins the admin has not enabled", () => {
    expect(resolvePluginNamesForSend(["ghost"], ["Weather"])).toEqual([])
  })

  it("dedupes case-insensitively", () => {
    expect(resolvePluginNamesForSend([" Weather ", "weather"], ["Weather"])).toEqual(["Weather"])
  })

  it("attaches nothing when no plugin was invoked", () => {
    expect(resolvePluginNamesForSend([], ["Weather", "Jira"])).toEqual([])
  })
})

describe("stored plugin selections from earlier builds", () => {
  const store = new Map<string, string>()
  const original = globalThis.localStorage

  beforeEach(() => {
    store.clear()
    store.set("ellmgate:webui:composer:plugins:user@example.com", JSON.stringify(["Weather", "Jira"]))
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
    }
  })

  afterEach(() => {
    globalThis.localStorage = original
  })

  it("do not attach plugins when none was invoked", () => {
    expect(resolvePluginNamesForSend([], ["Weather", "Jira"])).toEqual([])
  })

  it("do not add to the plugin a slash command invoked", () => {
    expect(resolvePluginNamesForSend(["jira"], ["Weather", "Jira"])).toEqual(["Jira"])
  })
})
