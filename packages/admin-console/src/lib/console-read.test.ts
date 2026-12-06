import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { readData } from "./console-read"

const Item = z.object({ id: z.string(), count: z.number() })

describe("readData", () => {
  it("returns the parsed data member of a house envelope", async () => {
    const response = Response.json({ data: { id: "a", count: 2, extra: true } })
    expect(await readData(response, Item)).toEqual({ id: "a", count: 2 })
  })

  it("treats a reply that fails the schema as invalid", async () => {
    expect(await readData(Response.json({ data: { id: "a", count: "2" } }), Item)).toBeNull()
    expect(await readData(Response.json({ id: "a", count: 2 }), Item)).toBeNull()
    expect(await readData(new Response("not json"), Item)).toBeNull()
  })
})
