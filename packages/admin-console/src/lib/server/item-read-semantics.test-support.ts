import { beforeEach, describe, expect, it } from "bun:test"
import {
  adminPrincipal,
  principal,
  routeEvent,
  type AccessSimulator,
  type SimulatedPrincipal,
} from "#lib/server/route-access.test-fixture.ts"

type RouteHandler = (event: never) => Response | Promise<Response>

export interface ItemReadSemanticsCase {
  readonly collection: string
  readonly route: Readonly<Record<string, unknown>>
  readonly access: AccessSimulator
  readonly homeId: string
  readonly foreignId: string
  readonly reader?: () => SimulatedPrincipal
  readonly deniedReader?: () => SimulatedPrincipal
  readonly anySignedInReader?: boolean
  readonly malformedId?: string
  readonly malformedIdStatus?: 400 | 404
  readonly checkItem?: (item: Readonly<Record<string, unknown>>) => void
}

function readHandler(route: Readonly<Record<string, unknown>>): RouteHandler {
  const candidate = route.GET
  if (typeof candidate !== "function") throw new Error("The route does not export GET")
  return candidate as RouteHandler
}

export function describeItemReadSemantics(spec: ItemReadSemanticsCase): void {
  const read = (id: string) =>
    readHandler(spec.route)(routeEvent(`http://localhost/api/v1/${spec.collection}/${id}`, { method: "GET" }, { id }))

  describe(`GET /api/v1/${spec.collection}/[id]`, () => {
    beforeEach(() => {
      spec.access.signIn(spec.reader ? spec.reader() : adminPrincipal())
    })

    it("answers 401 without a session", async () => {
      spec.access.signOut()
      expect((await read(spec.homeId)).status).toBe(401)
    })

    if (spec.anySignedInReader) {
      it("lets any signed-in member of the tenant read, like the collection", async () => {
        spec.access.signIn(principal())
        expect((await read(spec.homeId)).status).toBe(200)
      })
    } else {
      it("answers 403 to a caller without the read permission", async () => {
        spec.access.signIn(spec.deniedReader ? spec.deniedReader() : principal())
        expect((await read(spec.homeId)).status).toBe(403)
      })
    }

    it("answers 404 for an item in a foreign tenant", async () => {
      expect((await read(spec.foreignId)).status).toBe(404)
    })

    it(`answers ${spec.malformedIdStatus ?? 400} to an id that is not a UUID`, async () => {
      expect((await read(spec.malformedId ?? "not-a-uuid")).status).toBe(spec.malformedIdStatus ?? 400)
    })

    it("answers 200 with the item in a data envelope", async () => {
      const response = await read(spec.homeId)
      expect(response.status).toBe(200)
      const body = (await response.json()) as { data?: Record<string, unknown> }
      expect(body.data?.id).toBe(spec.homeId)
      if (spec.checkItem && body.data) spec.checkItem(body.data)
    })
  })
}
