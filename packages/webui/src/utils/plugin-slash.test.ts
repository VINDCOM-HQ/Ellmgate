import { describe, expect, it } from "bun:test"
import { expandPluginSlash, pluginToolNudge } from "./plugin-slash"

const tools = [
  { name: "helpdesk_create_ticket", description: "Raise a ticket", pluginName: "helpdesk" },
  { name: "weather_current", description: "Weather", pluginName: "weather" },
]

describe("expandPluginSlash", () => {
  it("expands a matching plugin tool into a nudge and returns the owning plugin", () => {
    const out = expandPluginSlash("/helpdesk_create_ticket login page is down", tools)
    expect(out).not.toBeNull()
    expect(out!.pluginName).toBe("helpdesk")
    expect(out!.text).toContain("`helpdesk_create_ticket`")
    expect(out!.text).toContain("Request: login page is down")
  })

  it("returns null when the leading token is not a known plugin tool", () => {
    expect(expandPluginSlash("/unknown_tool do it", tools)).toBeNull()
    expect(expandPluginSlash("just a normal prompt", tools)).toBeNull()
  })

  it("omits the request line when no arguments are supplied", () => {
    const out = expandPluginSlash("/weather_current", tools)
    expect(out).not.toBeNull()
    expect(out!.text).not.toContain("Request:")
  })
})

describe("pluginToolNudge", () => {
  it("references the tool key", () => {
    expect(pluginToolNudge("acme_create", "x")).toContain("`acme_create`")
  })
})
