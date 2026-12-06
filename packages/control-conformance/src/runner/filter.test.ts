import { describe, expect, it } from "bun:test"
import { ControlCase } from "../case/schema"
import type { CatalogueEntry } from "../catalogue/coverage"
import { areasOf, filterCases, lanesFor, listOption, parseShard, shardCases } from "./filter"

function spec(id: string, file: string, proves: string[]) {
  return {
    ...ControlCase.Schema.parse({
      id,
      title: "t",
      control: "c",
      proves,
      enforcedBy: "gateway",
      covers: ["packages/gateway/**"],
      request: { messages: [{ role: "user", content: "hi" }] },
      cells: { "*": {} },
    }),
    file,
  }
}

const CATALOGUE: CatalogueEntry[] = [
  {
    id: "gateway.mcp.grant-allows",
    title: "t",
    edition: "community",
    enforcedBy: "gateway",
    configuredAt: ["-"],
    surfaces: ["integration"],
    proofs: [],
    waivers: [],
    file: "packages/control-conformance/controls/gateway-mcp.controls.json",
    pack: "community",
  },
]

const MCP_CASE = spec("community.mcp.allow", "packages/control-conformance/cases/mcp/allow.case.json", [
  "gateway.mcp.grant-allows",
])

const CASES = [
  MCP_CASE,
  spec("community.rbac.viewer", "packages/control-conformance/cases/rbac/viewer.case.json", ["console.rbac.x"]),
]

describe("case filters", () => {
  it("splits comma lists and ignores empty items", () => {
    expect(listOption(undefined)).toBeNull()
    expect(listOption(" a, ,b ")).toEqual(["a", "b"])
    expect(listOption(",")).toBeNull()
  })

  it("derives areas from the catalogue files of proved controls and from the case folder", () => {
    expect(areasOf(MCP_CASE, CATALOGUE)).toEqual(["gateway-mcp", "mcp"])
  })

  it("filters by id, id or file glob and area together", () => {
    const pick = (filter: Parameters<typeof filterCases>[1]) => filterCases(CASES, filter, CATALOGUE).map((c) => c.id)
    expect(pick({ ids: null, globs: null, areas: null })).toHaveLength(2)
    expect(pick({ ids: null, globs: ["community.rbac.*"], areas: null })).toEqual(["community.rbac.viewer"])
    expect(pick({ ids: null, globs: ["**/mcp/*.case.json"], areas: null })).toEqual(["community.mcp.allow"])
    expect(pick({ ids: null, globs: null, areas: ["gateway-mcp"] })).toEqual(["community.mcp.allow"])
    expect(pick({ ids: null, globs: null, areas: ["rbac"] })).toEqual(["community.rbac.viewer"])
    expect(pick({ ids: ["community.mcp.allow"], globs: null, areas: ["rbac"] })).toEqual([])
  })

  it("keeps --no-live to the deterministic lane", () => {
    expect(lanesFor(undefined, true)).toEqual(["deterministic"])
    expect(lanesFor("all", false)).toEqual(["deterministic", "live"])
    expect(() => lanesFor("live", true)).toThrow("--no-live")
    expect(() => lanesFor("all", true)).toThrow("--no-live")
    expect(() => lanesFor("sometimes", false)).toThrow("unknown lane")
  })
})

describe("case shards", () => {
  const ids = ["c.engine-2", "a.mcp-1", "b.web-1", "c.engine-1", "a.mcp-2", "d.bot-1", "b.web-2"]
  const cases = ids.map((id) => ({ id }))

  it("reads i/n and refuses anything else", () => {
    expect(parseShard(undefined)).toBeNull()
    expect(parseShard("1/2")).toEqual({ index: 1, count: 2 })
    expect(parseShard("3/3")).toEqual({ index: 3, count: 3 })
    for (const bad of ["0/2", "3/2", "1/0", "1", "a/b", "1/2/3", " 1/2", "1/65"]) {
      expect(() => parseShard(bad)).toThrow()
    }
  })

  it("splits the sorted case ids round robin into disjoint shards that together hold every case once", () => {
    const first = shardCases(cases, { index: 1, count: 2 }).map((spec) => spec.id)
    const second = shardCases(cases, { index: 2, count: 2 }).map((spec) => spec.id)
    expect(first).toEqual(["a.mcp-1", "b.web-1", "c.engine-1", "d.bot-1"])
    expect(second).toEqual(["c.engine-2", "a.mcp-2", "b.web-2"])
    expect([...first, ...second].sort()).toEqual([...ids].sort())
    expect(first.filter((id) => second.includes(id))).toEqual([])
  })

  it("keeps the input order and gives the same shard whatever order the cases arrive in", () => {
    const reversed = [...cases].reverse()
    expect(
      shardCases(reversed, { index: 1, count: 2 })
        .map((spec) => spec.id)
        .sort(),
    ).toEqual(["a.mcp-1", "b.web-1", "c.engine-1", "d.bot-1"])
    expect(shardCases(cases, { index: 1, count: 1 })).toEqual(cases)
  })
})
