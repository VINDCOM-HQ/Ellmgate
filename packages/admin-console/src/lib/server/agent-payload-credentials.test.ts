import { describe, expect, it } from "bun:test"
import { toAgentDeclarativePlugins } from "./agent-payload-credentials"

const MANIFEST = {
  apiVersion: "ellmgate.plugin/v1",
  name: "a",
  description: "Plugin a",
  tools: [{ name: "echo", description: "Echo input", transform: { output: "{{input.text}}" } }],
}

describe("toAgentDeclarativePlugins", () => {
  it("emits enabled plugins with empty secrets regardless of what is stored", () => {
    const rows = [
      { name: "a", enabled: true, manifest: MANIFEST, allowedHosts: ["a.example.test"], secrets: { token: "s3cr3t" } },
      { name: "b", enabled: false, manifest: { ...MANIFEST, name: "b" }, allowedHosts: [] },
    ]
    const plugins = toAgentDeclarativePlugins(rows)
    expect(plugins).toEqual([{ manifest: MANIFEST, secrets: {}, allowedHosts: ["a.example.test"] }])
    expect(JSON.stringify(plugins)).not.toContain("s3cr3t")
  })

  it("never delivers a stored manifest that is not a valid plugin manifest", () => {
    const rows = [{ name: "broken", enabled: true, manifest: { name: "broken", tools: [] }, allowedHosts: [] }]
    expect(toAgentDeclarativePlugins(rows)).toEqual([])
  })
})
