import { describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

let authenticated = true

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: "t", userId: "u" }
  },
}))

const manifest = JSON.parse(
  await Bun.file(new URL("../../../../../../../web-categories/pack/manifest.json", import.meta.url)).text(),
) as { version: string; sha256: string; entryCount: number }

const { GET } = await import("./+server")

function get(): Promise<Response> {
  return Promise.resolve(
    GET({ request: new Request("http://admin.test/api/v1/web-search/categories") } as unknown as Parameters<
      typeof GET
    >[0]),
  )
}

describe("GET /api/v1/web-search/categories", () => {
  it("refuses an unauthenticated request", async () => {
    authenticated = false
    const response = await get()
    authenticated = true
    expect(response.status).toBe(401)
  })

  it("lists the categories with labels, limited coverage and help, and the bundled pack version", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { data } = (await response.json()) as {
      data: {
        categories: { id: string; label: string; limited: boolean; help: string }[]
        pack: { version: string; sha256: string; entryCount: number }
      }
    }
    expect(data.pack).toMatchObject({
      version: manifest.version,
      sha256: manifest.sha256,
      entryCount: manifest.entryCount,
    })
    const ids = data.categories.map((category) => category.id)
    expect(ids).toContain("professional-networking")
    const adult = data.categories.find((category) => category.id === "adult")
    expect(adult?.help).toContain("adult dating")
    expect(adult?.help).toContain("NSFW AI companion")
    expect(data.categories.filter((category) => category.limited).map((category) => category.id)).toEqual([
      "piracy",
      "extremism",
      "drugs",
      "weapons",
    ])
  })
})
