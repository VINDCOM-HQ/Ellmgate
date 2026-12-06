import { describe, expect, it } from "bun:test"
import { createAllPages, createTranscriptPages } from "#lib/console-pages.ts"

function scripted(pages: Record<string, Response>) {
  const seen: string[] = []
  const allPages = createAllPages(async (path) => {
    seen.push(path)
    return pages[path] ?? new Response("{}", { status: 404 })
  })
  return { allPages, seen }
}

describe("allPages", () => {
  it("follows nextCursor and answers the whole collection under data", async () => {
    const { allPages, seen } = scripted({
      "/api/v1/users": Response.json({ data: [{ id: "a" }], nextCursor: "c1" }),
      "/api/v1/users?cursor=c1": Response.json({ data: [{ id: "b" }], nextCursor: null }),
    })
    const response = await allPages("/api/v1/users")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [{ id: "a" }, { id: "b" }] })
    expect(seen).toEqual(["/api/v1/users", "/api/v1/users?cursor=c1"])
  })

  it("keeps the caller's query parameters on every page", async () => {
    const { allPages, seen } = scripted({
      "/api/v1/users?includeServiceAccounts=true": Response.json({ data: [], nextCursor: "c1" }),
      "/api/v1/users?includeServiceAccounts=true&cursor=c1": Response.json({ data: [{ id: "x" }], nextCursor: null }),
    })
    expect(await (await allPages("/api/v1/users?includeServiceAccounts=true")).json()).toEqual({ data: [{ id: "x" }] })
    expect(seen).toHaveLength(2)
  })

  it("answers the first failing page unchanged", async () => {
    const refusal = Response.json({ error: { code: "forbidden", message: "Forbidden", status: 403 } }, { status: 403 })
    const { allPages } = scripted({
      "/api/v1/users": Response.json({ data: [{ id: "a" }], nextCursor: "c1" }),
      "/api/v1/users?cursor=c1": refusal,
    })
    expect(await allPages("/api/v1/users")).toBe(refusal)
  })

  it("treats a reply outside the list envelope as an unexpected reply", async () => {
    const { allPages } = scripted({ "/api/v1/users": Response.json([{ id: "a" }]) })
    const response = await allPages("/api/v1/users")
    expect(response.status).toBe(502)
    expect((await response.json()).error.code).toBe("unexpected_reply")
  })

  it("stops at the page cap instead of looping forever", async () => {
    let calls = 0
    const allPages = createAllPages(async () => {
      calls += 1
      return Response.json({ data: [{ id: String(calls) }], nextCursor: `c${calls}` })
    }, 3)
    const body = await (await allPages("/api/v1/users")).json()
    expect(calls).toBe(3)
    expect(body.data).toHaveLength(3)
  })
})

describe("transcript pages", () => {
  it("follows older pages from the newest and joins them oldest first", async () => {
    const pages: Record<string, Response> = {
      "/t": Response.json({ data: [{ id: "c" }, { id: "d" }], nextCursor: "older" }),
      "/t?cursor=older": Response.json({ data: [{ id: "a" }, { id: "b" }], nextCursor: null }),
    }
    const seen: string[] = []
    const transcriptPages = createTranscriptPages(async (path) => {
      seen.push(path)
      return pages[path] ?? new Response("{}", { status: 404 })
    })
    expect(await (await transcriptPages("/t")).json()).toEqual({
      data: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
    })
    expect(seen).toEqual(["/t", "/t?cursor=older"])
  })
})
