import { describe, expect, it } from "bun:test"
import { buildPaginationView, paginationHref } from "./pagination"

describe("pagination with a known total", () => {
  it("disables previous on the first page", () => {
    const view = buildPaginationView({ limit: 10, offset: 0, returned: 10, total: 25 })
    expect(view.hasPrev).toBe(false)
    expect(view.hasNext).toBe(true)
    expect(view.rangeLabel).toBe("1–10 of 25")
  })

  it("enables both on a middle page", () => {
    const view = buildPaginationView({ limit: 10, offset: 10, returned: 10, total: 25 })
    expect(view.hasPrev).toBe(true)
    expect(view.hasNext).toBe(true)
    expect(view.rangeLabel).toBe("11–20 of 25")
  })

  it("disables next on the last page", () => {
    const view = buildPaginationView({ limit: 10, offset: 20, returned: 5, total: 25 })
    expect(view.hasPrev).toBe(true)
    expect(view.hasNext).toBe(false)
    expect(view.rangeLabel).toBe("21–25 of 25")
  })

  it("handles an exactly-full last page without offering an empty next", () => {
    const view = buildPaginationView({ limit: 10, offset: 20, returned: 10, total: 30 })
    expect(view.hasNext).toBe(false)
  })

  it("reports no results for an empty collection", () => {
    const view = buildPaginationView({ limit: 10, offset: 0, returned: 0, total: 0 })
    expect(view.rangeLabel).toBe("No results")
    expect(view.hasNext).toBe(false)
    expect(view.hasPrev).toBe(false)
  })

  it("still offers a way back from an out-of-range offset", () => {
    const view = buildPaginationView({ limit: 10, offset: 500, returned: 0, total: 25 })
    expect(view.hasPrev).toBe(true)
    expect(view.hasNext).toBe(false)
    expect(view.prevOffset).toBe(490)
  })
})

describe("pagination without a total, which must not be invented", () => {
  it("offers next only while a full page comes back", () => {
    expect(buildPaginationView({ limit: 10, offset: 0, returned: 10 }).hasNext).toBe(true)
    expect(buildPaginationView({ limit: 10, offset: 10, returned: 4 }).hasNext).toBe(false)
  })

  it("labels the range without claiming a total it does not have", () => {
    const view = buildPaginationView({ limit: 10, offset: 10, returned: 10 })
    expect(view.rangeLabel).toBe("11–20")
    expect(view.totalKnown).toBe(false)
    expect(view.rangeLabel).not.toContain("of")
  })

  it("treats a null total as unknown rather than as zero", () => {
    const view = buildPaginationView({ limit: 10, offset: 0, returned: 10, total: null })
    expect(view.totalKnown).toBe(false)
    expect(view.hasNext).toBe(true)
  })
})

describe("links preserve the surrounding query", () => {
  it("keeps an unrelated filter when paging", () => {
    expect(paginationHref("/wiki/review", "?reason=canonical_promotion", 50, 50)).toBe(
      "/wiki/review?reason=canonical_promotion&limit=50&offset=50",
    )
  })

  it("drops offset on the first page rather than writing offset=0", () => {
    expect(paginationHref("/wiki/review", "?reason=x&offset=50", 0, 50)).toBe("/wiki/review?reason=x&limit=50")
  })

  it("replaces an existing offset rather than appending a second one", () => {
    const href = paginationHref("/wiki/audit", "?tab=retrieval&offset=10&limit=10", 20, 10)
    expect(href.match(/offset=/g)?.length).toBe(1)
    expect(href).toContain("tab=retrieval")
    expect(href).toContain("offset=20")
  })

  it("preserves the audit tab and the review reason across pages", () => {
    expect(paginationHref("/wiki/audit", "?tab=retrieval", 10, 10)).toContain("tab=retrieval")
    expect(paginationHref("/wiki/review", "?reason=contradiction", 10, 10)).toContain("reason=contradiction")
  })

  it("produces a bare path when there is nothing to preserve", () => {
    expect(paginationHref("/wiki/page/finance", "", 0, 50)).toBe("/wiki/page/finance?limit=50")
  })
})
