import { describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const asked: unknown[] = []
let securityManager = true

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: unknown) => {
    asked.push(permission)
    if (!securityManager) throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "t", userId: "u", roles: [] }
  },
}))

const { requireCanaryPlantingAuthority } = await import("./integration-key-canary-authority")

const request = new Request("http://localhost/api/v1/integration-access-keys")

describe("requireCanaryPlantingAuthority", () => {
  it("asks for nothing when the switch is left out or unchanged", async () => {
    asked.length = 0
    securityManager = false
    await requireCanaryPlantingAuthority(request, true, undefined)
    await requireCanaryPlantingAuthority(request, true, true)
    await requireCanaryPlantingAuthority(request, false, false)
    expect(asked).toEqual([])
  })

  it("needs manage_security to change the switch either way", async () => {
    asked.length = 0
    securityManager = true
    await requireCanaryPlantingAuthority(request, true, false)
    await requireCanaryPlantingAuthority(request, false, true)
    expect(asked).toEqual(["manage_security", "manage_security"])
  })

  it("refuses a caller without manage_security with 403", async () => {
    securityManager = false
    await expect(requireCanaryPlantingAuthority(request, true, false)).rejects.toMatchObject({ status: 403 })
  })
})
