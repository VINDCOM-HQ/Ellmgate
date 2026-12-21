import { describe, expect, it } from "bun:test"
import { loadEditionLimit, pausedSet } from "./edition-limit-client"

const PAUSED = "11111111-0000-4000-8000-000000000004"
const usage = { edition: "community", resource: "models", limit: 3, count: 4, pausedIds: [PAUSED] }

describe("loadEditionLimit", () => {
  it("reads the usage for one resource", async () => {
    const paths: string[] = []
    const result = await loadEditionLimit(async (path) => {
      paths.push(path)
      return Response.json({ data: usage })
    }, "models")
    expect(paths).toEqual(["/api/v1/edition-limits?resource=models"])
    expect(result).toEqual(usage)
    expect([...pausedSet(result)]).toEqual([PAUSED])
  })

  it("returns null on a refusal, a malformed body or a network failure", async () => {
    expect(await loadEditionLimit(async () => new Response(null, { status: 403 }), "policies")).toBeNull()
    expect(await loadEditionLimit(async () => Response.json({ data: { ...usage, limit: "3" } }), "models")).toBeNull()
    expect(await loadEditionLimit(async () => Response.json([]), "models")).toBeNull()
    expect(
      await loadEditionLimit(async () => {
        throw new Error("offline")
      }, "models"),
    ).toBeNull()
    expect(pausedSet(null).size).toBe(0)
  })
})
