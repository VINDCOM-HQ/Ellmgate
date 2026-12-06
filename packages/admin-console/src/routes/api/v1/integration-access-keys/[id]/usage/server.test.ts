import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualApiUtils from "#lib/server/api-utils.ts"

const requireRole = mock(async () => ({ tenantId: "11111111-1111-4111-8111-111111111111" }))
const loadUsage = mock(async () => ({ keyId: "22222222-2222-4222-8222-222222222222" }))

mock.module("#lib/server/auth.ts", () => ({ requireRole }))
mock.module("#lib/server/integration-key-usage.ts", () => ({
  parseIntegrationKeyUsageDays: (value: string | null) => (value === null ? 30 : Number(value)),
  loadIntegrationKeyUsage: loadUsage,
}))
mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  parseInput: actualApiUtils.parseInput,
  handleError: () => new Response("error", { status: 500 }),
}))

const { GET } = await import("./+server")

describe("GET integration key usage", () => {
  beforeEach(() => {
    requireRole.mockClear()
    loadUsage.mockClear()
  })

  it("requires admin access and scopes the lookup to the authenticated deployment tenant", async () => {
    const request = new Request(
      "http://localhost/api/v1/integration-access-keys/22222222-2222-4222-8222-222222222222/usage?days=14",
    )
    const response = await GET({
      request,
      params: { id: "22222222-2222-4222-8222-222222222222" },
      url: new URL(request.url),
    } as never)

    expect(requireRole).toHaveBeenCalledWith(request, ["manage_ai", "view_configuration"])
    expect(loadUsage).toHaveBeenCalledWith({
      tenantId: "11111111-1111-4111-8111-111111111111",
      keyId: "22222222-2222-4222-8222-222222222222",
      days: 14,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
})
