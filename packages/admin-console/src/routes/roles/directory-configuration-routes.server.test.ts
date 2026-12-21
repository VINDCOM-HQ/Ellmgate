import { afterAll, describe, expect, it, mock } from "bun:test"
import { ROLE_DIRECTORY_PERMISSIONS, ROLE_WRITE_PERMISSIONS, USER_DIRECTORY_PERMISSIONS } from "#lib/access-permissions.ts"

let permitted = true
let authMode = "local"
let requested: readonly string[] = []
mock.module("#lib/server/page-auth.ts", () => ({ guardPageLoad: async (_url: URL, authenticate: () => Promise<unknown>) => authenticate() }))
async function authorize(permissions: readonly string[]) {
  requested = permissions
  if (!permitted) throw new Error("forbidden")
  return {}
}
mock.module("#lib/server/department-auth.ts", () => ({ requireAnyPermission: async (_request: Request, permissions: readonly string[]) => authorize(permissions) }))
mock.module("#lib/server/auth.ts", () => ({ requireRole: async (_request: Request, permission: string) => authorize([permission]) }))
mock.module("#lib/server/auth-mode.ts", () => ({ resolveAuthMode: () => authMode }))

const routes = [
  ["role create", await import("./new/+page.server"), ROLE_WRITE_PERMISSIONS],
  ["role edit", await import("./[id]/+page.server"), ROLE_DIRECTORY_PERMISSIONS],
  ["department create", await import("../departments/new/+page.server"), ["manage_departments"]],
  ["department edit", await import("../departments/[id]/+page.server"), ["manage_departments"]],
  ["user create", await import("../users/new/+page.server"), ["manage_users"]],
  ["user edit", await import("../users/[id]/+page.server"), USER_DIRECTORY_PERMISSIONS],
] as const
const url = new URL("https://console.example.test/configuration")
const event = { request: new Request(url), url }
type Load = (event: typeof event) => Promise<unknown>

describe("directory configuration route access", () => {
  for (const [name, route, permissions] of routes) {
    it(`${name} requires its existing directory or write permissions`, async () => {
      permitted = true
      authMode = "local"
      await expect((route.load as unknown as Load)(event)).resolves.toEqual({})
      expect(requested).toEqual(permissions)
      permitted = false
      await expect((route.load as unknown as Load)(event)).rejects.toThrow("forbidden")
    })
  }
  it("refuses local account creation outside local authentication mode", async () => {
    permitted = true
    authMode = "oidc"
    await expect((routes[4][1].load as unknown as Load)(event)).rejects.toMatchObject({ status: 403 })
  })
})
afterAll(() => mock.restore())
