import { afterAll, describe, expect, it, mock } from "bun:test"

let allowed = true
let requiredPermission = ""
mock.module("#lib/server/page-auth.ts", () => ({ guardPageLoad: async (_url: URL, authenticate: () => Promise<unknown>) => authenticate() }))
mock.module("#lib/server/auth.ts", () => ({ requireRole: async (_request: Request, permission: string) => {
  requiredPermission = permission
  if (!allowed) throw new Error("forbidden")
  return { tenantId: "configured-tenant" }
} }))

const routes = [
  ["declarative-plugins", "manage_ai", await import("./declarative-plugins/new/+page.server"), await import("./declarative-plugins/[id]/edit/+page.server")],
  ["policies", "manage_security", await import("./policies/new/+page.server"), await import("./policies/[id]/edit/+page.server")],
  ["sandbox-policies", "manage_security", await import("./sandbox-policies/new/+page.server"), await import("./sandbox-policies/[id]/edit/+page.server")],
  ["elevated-execution", "manage_security", await import("./elevated-execution/new/+page.server"), await import("./elevated-execution/[id]/edit/+page.server")],
] as const

describe("Configuration editor route permissions", () => {
  for (const [route, permission, create, edit] of routes) {
    for (const [operation, handler] of [["new", create.load], ["edit", edit.load]] as const) {
      const load = handler as unknown as (event: { request: Request; url: URL }) => Promise<unknown>
      const url = new URL(`https://console.example.test/${route}/${operation}`)
      it(`${route} ${operation} rejects viewers without ${permission}`, async () => {
        allowed = false
        await expect(load({ request: new Request(url), url })).rejects.toThrow("forbidden")
        expect(requiredPermission).toBe(permission)
      })
      it(`${route} ${operation} permits its existing configuration permission`, async () => {
        allowed = true
        expect(await load({ request: new Request(url), url })).toEqual({})
        expect(requiredPermission).toBe(permission)
      })
    }
  }
})

afterAll(() => mock.restore())
