import { beforeEach, describe, expect, it } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { adminPrincipal, principal, routeEvent, type AccessSimulator } from "#lib/server/route-access.test-fixture.ts"

type RouteHandler = (event: never) => Response | Promise<Response>

export interface ItemRouteSemanticsCase {
  readonly collection: string
  readonly route: Readonly<Record<string, unknown>>
  readonly access: AccessSimulator
  readonly homeId: string
  readonly foreignId: string
  readonly validPatch: Readonly<Record<string, unknown>>
  readonly invalidPatch: unknown
  readonly checkPatchSuccess?: boolean
  readonly malformedIds?: readonly string[]
  readonly malformedIdStatus?: 400 | 404
}

function handler(route: Readonly<Record<string, unknown>>, method: string): RouteHandler {
  const candidate = route[method]
  if (typeof candidate !== "function") throw new Error(`The route does not export ${method}`)
  return candidate as RouteHandler
}

export function describeItemRouteSemantics(spec: ItemRouteSemanticsCase): void {
  const itemUrl = (id: string) => `http://localhost/api/v1/${spec.collection}/${id}`

  const patch = (id: string, body: unknown) =>
    handler(
      spec.route,
      "PATCH",
    )(
      routeEvent(
        itemUrl(id),
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        { id },
      ),
    )

  const remove = (id: string) => handler(spec.route, "DELETE")(routeEvent(itemUrl(id), { method: "DELETE" }, { id }))

  const read = (id: string) => handler(spec.route, "GET")(routeEvent(itemUrl(id), { method: "GET" }, { id }))

  describe(`/api/v1/${spec.collection}/[id] method semantics`, () => {
    beforeEach(() => {
      spec.access.signIn(adminPrincipal())
    })

    it("updates with PATCH and has no PUT handler", () => {
      expect(typeof spec.route.PATCH).toBe("function")
      expect(spec.route.PUT).toBeUndefined()
    })

    it("requires a CSRF token for PATCH and DELETE", () => {
      expect(requiresCsrfCheck(`/api/v1/${spec.collection}/${spec.homeId}`, "PATCH")).toBe(true)
      expect(requiresCsrfCheck(`/api/v1/${spec.collection}/${spec.homeId}`, "DELETE")).toBe(true)
    })

    it("answers 401 to an unauthenticated PATCH and DELETE", async () => {
      spec.access.signOut()
      expect((await patch(spec.homeId, spec.validPatch)).status).toBe(401)
      expect((await remove(spec.homeId)).status).toBe(401)
    })

    it("answers 403 to a member without the admin role", async () => {
      spec.access.signIn(principal())
      expect((await patch(spec.homeId, spec.validPatch)).status).toBe(403)
      expect((await remove(spec.homeId)).status).toBe(403)
    })

    it("answers 400 to an invalid PATCH body", async () => {
      const response = await patch(spec.homeId, spec.invalidPatch)
      expect(response.status).toBe(400)
    })

    it("answers 404 for an item in a foreign tenant", async () => {
      expect((await patch(spec.foreignId, spec.validPatch)).status).toBe(404)
      expect((await remove(spec.foreignId)).status).toBe(404)
    })

    if (spec.malformedIds) {
      const malformedIds = spec.malformedIds
      const expected = spec.malformedIdStatus ?? 400
      it(`answers ${expected} to an id that is not a UUID on every method`, async () => {
        for (const id of malformedIds) {
          if (typeof spec.route.GET === "function") expect((await read(id)).status).toBe(expected)
          expect((await patch(id, spec.validPatch)).status).toBe(expected)
          expect((await remove(id)).status).toBe(expected)
        }
      })
    }

    if (spec.checkPatchSuccess !== false) {
      it("answers 200 with the updated item in a data envelope", async () => {
        const response = await patch(spec.homeId, spec.validPatch)
        expect(response.status).toBe(200)
        const body = (await response.json()) as { data?: { id?: string } }
        expect(body.data?.id).toBe(spec.homeId)
      })
    }

    it("answers 204 with no body to a DELETE", async () => {
      const response = await remove(spec.homeId)
      expect(response.status).toBe(204)
      expect(await response.text()).toBe("")
    })
  })
}
