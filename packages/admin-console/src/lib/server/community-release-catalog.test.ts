import { describe, expect, it } from "bun:test"
import { fetchCommunityReleaseCatalog } from "./community-release-catalog"

const repo = "VINDCOM-HQ/ellmgate"
const url = `https://api.github.com/repos/${repo}/releases/latest`
const release = { assets: [{ id: 42, name: "ellmgate-release-catalog.jws" }] }
const options = { repo, apiVersion: "2022-11-28", userAgent: "Ellmgate-Admin-Console" }

function queue(responses: Response[]) {
  const calls: { url: string; init?: RequestInit }[] = []
  return {
    calls,
    request: (async (input, init) => {
      calls.push({ url: String(input), init })
      const response = responses.shift()
      if (!response) throw new Error("Unexpected catalog request")
      return response
    }) satisfies typeof fetch,
  }
}

describe("Community catalog transport", () => {
  it("reads only the named public release asset without sending an authorization header", async () => {
    const { calls, request } = queue([
      Response.json(release),
      new Response(null, { status: 302, headers: { location: "https://release-assets.githubusercontent.com/catalog" } }),
      new Response("compact.signed.catalog"),
    ])
    expect(await fetchCommunityReleaseCatalog({ ...options, fetchFn: request })).toBe("compact.signed.catalog")
    expect(calls.map((call) => call.url)).toEqual([
      url,
      `https://api.github.com/repos/${repo}/releases/assets/42`,
      "https://release-assets.githubusercontent.com/catalog",
    ])
    expect(calls.every((call) => !new Headers(call.init?.headers).has("authorization"))).toBe(true)
    expect(calls[2]?.init?.redirect).toBe("error")
  })

  it("rejects unexpected asset redirects", async () => {
    const { calls, request } = queue([
      Response.json(release),
      new Response(null, {
        status: 302,
        headers: { location: "https://release-assets.githubusercontent.com.example.test/catalog" },
      }),
    ])
    expect(await fetchCommunityReleaseCatalog({ ...options, fetchFn: request })).toBeNull()
    expect(calls).toHaveLength(2)
  })

  it("leaves an existing release with no catalog asset untouched", async () => {
    const { calls, request } = queue([Response.json({ assets: [] })])
    expect(await fetchCommunityReleaseCatalog({ ...options, fetchFn: request })).toBeNull()
    expect(calls).toHaveLength(1)
  })
})
