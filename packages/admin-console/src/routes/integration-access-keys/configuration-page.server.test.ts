import { afterAll, describe, expect, it, mock } from "bun:test"

let canManage = true
let catalogueReads = 0
mock.module("#lib/server/page-auth.ts", () => ({ guardPageLoad: async (_url: URL, authenticate: () => Promise<unknown>) => authenticate() }))
mock.module("#lib/server/auth.ts", () => ({ requireRole: async (_request: Request, roles: string[]) => {
  if (!canManage || roles.length !== 1 || roles[0] !== "manage_ai") throw new Error("forbidden")
  return { tenantId: "configured-tenant" }
} }))
mock.module("#lib/server/gateway-chat-url.ts", () => ({ gatewayChatBaseUrl: () => "https://gateway.example.test/v1" }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  listActivatableMcpServerNames: async () => { catalogueReads++; return ["knowledge"] },
  listSelectableModels: async () => { catalogueReads++; return [] },
}))
mock.module("#lib/server/license-features.ts", () => ({ getEffectiveLicenseContext: async () => ({ features: { basicSecretScanning: false } }) }))

const create = await import("./new/+page.server")
const edit = await import("./[id]/+page.server")

describe("integration-key configuration routes", () => {
  for (const [name, handler] of [["create", create.load], ["edit", edit.load]] as const) {
    const load = handler as unknown as (event: { request: Request; url: URL }) => Promise<unknown>
    const url = new URL(`https://console.example.test/integration-access-keys/${name}`)
    it(`${name} requires manage_ai before reading configuration`, async () => {
      canManage = false
      catalogueReads = 0
      await expect(load({ request: new Request(url), url })).rejects.toThrow("forbidden")
      expect(catalogueReads).toBe(0)
    })
    it(`${name} retains Community configuration without licensed security controls`, async () => {
      canManage = true
      expect(await load({ request: new Request(url), url })).toEqual({
        gatewayBaseUrl: "https://gateway.example.test/v1", activatableMcpServers: ["knowledge"], selectableModels: [], canaryTokensLicensed: false,
      })
    })
  }
})
afterAll(() => mock.restore())
