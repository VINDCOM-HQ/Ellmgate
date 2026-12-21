import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const tenantId = "11111111-1111-4111-8111-111111111111"
const id = "22222222-2222-4222-8222-222222222222"
const firstSeenAt = new Date("2026-12-01T10:00:00Z")
const lastSeenAt = new Date("2026-12-02T10:00:00Z")
const requireRole = mock(async (_request: Request, _actions: string[]) => ({ tenantId }))
const list = mock(async (_tenantId: string, _id: string) => [{ name: "read_dir", firstSeenAt, lastSeenAt }])

mock.module("#lib/server/auth.ts", () => ({ requireRole }))
mock.module("#lib/server/integration-observed-client-tools.ts", () => ({ listObservedClientTools: list }))

const { GET } = await import("./+server")

describe("Admin observed client tools", () => {
  beforeEach(() => {
    requireRole.mockClear()
    list.mockClear()
  })

  it("requires configuration access and returns only the scoped catalogue with no-store caching", async () => {
    const request = new Request(`http://localhost/api/v1/integration-access-keys/${id}/observed-client-tools`)
    const response = await GET({ request, params: { id } } as Parameters<typeof GET>[0])
    expect(requireRole).toHaveBeenCalledWith(request, ["manage_ai", "view_configuration"])
    expect(list).toHaveBeenCalledWith(tenantId, id)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: [{ name: "read_dir", firstSeenAt: firstSeenAt.toISOString(), lastSeenAt: lastSeenAt.toISOString() }],
    })
  })

  it("refuses a caller without configuration access before looking up the key", async () => {
    requireRole.mockRejectedValueOnce(new ApiError(403, "Forbidden"))
    const request = new Request(`http://localhost/api/v1/integration-access-keys/${id}/observed-client-tools`)
    const response = await GET({ request, params: { id } } as Parameters<typeof GET>[0])
    expect(response.status).toBe(403)
    expect(list).not.toHaveBeenCalled()
  })
})
