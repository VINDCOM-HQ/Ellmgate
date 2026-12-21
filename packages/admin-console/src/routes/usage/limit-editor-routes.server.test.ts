import { afterAll, describe, expect, it, mock } from "bun:test"
import { GATEWAY_BUDGET_READ_PERMISSIONS, USAGE_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"

let permitted = true
let requested: readonly string[] = []
mock.module("#lib/server/page-auth.ts", () => ({ guardPageLoad: async (_url: URL, authenticate: () => Promise<unknown>) => authenticate() }))
async function authorize(permissions: readonly string[]) {
  requested = permissions
  if (!permitted) throw new Error("forbidden")
  return {}
}
mock.module("#lib/server/department-auth.ts", () => ({ requireAnyPermission: async (_request: Request, permissions: readonly string[]) => authorize(permissions) }))
mock.module("#lib/server/auth.ts", () => ({ requireRole: async (_request: Request, permission: string) => authorize([permission]) }))

const routes = [
  ["token limit create", await import("./token-limits/new/+page.server"), ["manage_usage"]],
  ["token limit edit", await import("./token-limits/[id]/+page.server"), USAGE_VIEW_PERMISSIONS],
  ["gateway budget create", await import("./gateway-budgets/new/+page.server"), ["manage_usage"]],
  ["gateway budget edit", await import("./gateway-budgets/[id]/+page.server"), GATEWAY_BUDGET_READ_PERMISSIONS],
] as const
const url = new URL("https://console.example.test/usage/configuration")
const event = { request: new Request(url), url }
type Load = (event: typeof event) => Promise<unknown>

describe("usage limit editor route access", () => {
  for (const [name, route, permissions] of routes) {
    it(`${name} needs the same permission as its API`, async () => {
      permitted = true
      await expect((route.load as unknown as Load)(event)).resolves.toEqual({})
      expect(requested).toEqual(permissions)
      permitted = false
      await expect((route.load as unknown as Load)(event)).rejects.toThrow("forbidden")
    })
  }
})
afterAll(() => mock.restore())
