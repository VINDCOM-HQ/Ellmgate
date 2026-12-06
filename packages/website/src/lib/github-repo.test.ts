import { describe, expect, it } from "bun:test"
import { fetchRepoStats, formatStarCount } from "./github-repo"

const okResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })

describe("fetchRepoStats", () => {
  it("returns stars and forks from a valid GitHub reply", async () => {
    const stats = await fetchRepoStats("VINDCOM-HQ/ellmgate", async () =>
      okResponse({ stargazers_count: 1234, forks_count: 56, full_name: "VINDCOM-HQ/ellmgate" }),
    )
    expect(stats).toEqual({ stars: 1234, forks: 56 })
  })

  it("returns null when the repository is not public yet", async () => {
    const stats = await fetchRepoStats("VINDCOM-HQ/ellmgate", async () => new Response("{}", { status: 404 }))
    expect(stats).toBeNull()
  })

  it("returns null for a reply that does not match the expected shape", async () => {
    const stats = await fetchRepoStats("VINDCOM-HQ/ellmgate", async () => okResponse({ stargazers_count: "lots" }))
    expect(stats).toBeNull()
  })

  it("returns null when the request fails", async () => {
    const stats = await fetchRepoStats("VINDCOM-HQ/ellmgate", async () => {
      throw new Error("offline")
    })
    expect(stats).toBeNull()
  })

  it("refuses a repository slug that is not owner/name", async () => {
    const calls: string[] = []
    const stats = await fetchRepoStats("../../evil", async (url) => {
      calls.push(String(url))
      return okResponse({ stargazers_count: 1, forks_count: 1 })
    })
    expect(stats).toBeNull()
    expect(calls).toEqual([])
  })
})

describe("formatStarCount", () => {
  it("shows small counts in full and large counts in thousands", () => {
    expect(formatStarCount(0)).toBe("0")
    expect(formatStarCount(999)).toBe("999")
    expect(formatStarCount(1234)).toBe("1.2k")
    expect(formatStarCount(15000)).toBe("15k")
  })
})
