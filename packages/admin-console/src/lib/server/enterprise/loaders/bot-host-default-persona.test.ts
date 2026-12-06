import { afterAll, describe, expect, it, mock } from "bun:test"

const lookups: { tenantId: string; app: string | undefined }[] = []
let resolved: { name: string } | undefined = { name: "conformance" }

mock.module("#lib/server/default-persona.ts", () => ({
  resolveDefaultPersona: async (tenantId: string, app: string | undefined) => {
    lookups.push({ tenantId, app })
    return resolved
  },
}))

const { botHostConsoleHost } = await import("./bot-host")

afterAll(() => {
  mock.restore()
})

describe("bot host console resolveDefaultPersonaName", () => {
  it("answers the bots default the gateway and the engine use", async () => {
    expect(await botHostConsoleHost().resolveDefaultPersonaName("tenant-a", "bots")).toBe("conformance")
    expect(lookups).toEqual([{ tenantId: "tenant-a", app: "bots" }])
  })

  it("answers null when the tenant has no usable persona", async () => {
    resolved = undefined
    expect(await botHostConsoleHost().resolveDefaultPersonaName("tenant-a", "bots")).toBeNull()
  })
})
