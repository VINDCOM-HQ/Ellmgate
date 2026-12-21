import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { toAgentDeclarativePlugins } from "#lib/server/agent-payload-credentials.ts"

const pageSource = readFileSync(join(import.meta.dir, "Configuration.svelte"), "utf8")

describe("Plugins editor secret copy", () => {
  it("matches delivery: clients never receive plugin secrets", () => {
    const delivered = toAgentDeclarativePlugins([
      {
        name: "billing",
        enabled: true,
        allowedHosts: ["api.example.com"],
        manifest: { name: "billing", version: "1.0.0", tools: [] },
      },
    ])
    for (const plugin of delivered) expect(plugin.secrets).toEqual({})
    expect(/sidecar mode receives them/i.test(pageSource)).toBe(false)
    expect(pageSource.includes("Clients never receive plugin secrets")).toBe(true)
  })
})
