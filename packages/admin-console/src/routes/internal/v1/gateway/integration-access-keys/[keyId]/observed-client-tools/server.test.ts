import { beforeEach, describe, expect, it, mock } from "bun:test"

const token = "gateway-service-fixture-0123456789abcdef"
const tenant = "11111111-1111-4111-8111-111111111111"
const key = "22222222-2222-4222-8222-222222222222"
const store = mock(async (_tenantId: string, _keyId: string, _names: string[]) => undefined)
const resolveTenant = mock(async () => tenant)

mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: token }) }))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: resolveTenant }))
mock.module("#lib/server/integration-observed-client-tools.ts", () => ({ storeObservedClientTools: store }))

const { POST } = await import("./+server")

function report(body: string, authorization?: string, keyId = key) {
  const headers = authorization ? { Authorization: `Bearer ${authorization}` } : undefined
  const request = new Request(
    `http://localhost/internal/v1/gateway/integration-access-keys/${keyId}/observed-client-tools`,
    {
      method: "POST",
      headers,
      body,
    },
  )
  return POST({ request, params: { keyId } } as Parameters<typeof POST>[0])
}

describe("Gateway client tool observations", () => {
  beforeEach(() => {
    store.mockClear()
    resolveTenant.mockClear()
  })

  it("accepts tool names over the authenticated service route within the configured deployment", async () => {
    const response = await report(JSON.stringify({ toolNames: ["read_dir", "Search-API"] }), token)
    expect(response.status).toBe(204)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(store).toHaveBeenCalledWith(tenant, key, ["read_dir", "Search-API"])
  })

  it("refuses unauthenticated reports without resolving or storing a deployment", async () => {
    expect((await report('{"toolNames":["read_dir"]}')).status).toBe(401)
    expect((await report('{"toolNames":["read_dir"]}', "wrong")).status).toBe(401)
    expect(resolveTenant).not.toHaveBeenCalled()
    expect(store).not.toHaveBeenCalled()
  })

  it("rejects additional data, unsafe names, invalid key IDs and oversized streams", async () => {
    for (const body of [
      { toolNames: ["read_dir"], tenantId: tenant },
      { toolNames: ["read_dir\n"] },
      { toolNames: ["contains a space"] },
      { toolNames: ["a".repeat(65)] },
      { toolNames: Array.from({ length: 65 }, (_, index) => `name_${index}`) },
      { toolNames: [{ name: "read_dir", description: "discard" }] },
    ]) {
      expect((await report(JSON.stringify(body), token)).ok).toBe(false)
    }
    expect((await report('{"toolNames":["read_dir"]}', token, "bad-key")).ok).toBe(false)
    expect((await report(" ".repeat(5_000), token)).status).toBe(413)
    expect(store).not.toHaveBeenCalled()
  })
})
