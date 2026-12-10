import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import {
  findNavFailures,
  guidesFor,
  isHeldBack,
  isEnterpriseRoute,
  parseEnterpriseRoutes,
  parseNavEntries,
  runCli,
} from "./check-doc-nav.ts"

const SIDEBAR =
  '"admin-console/integration-access-keys" "webui/getting-started" "admin-console/usage-and-limits" "admin-console/evaluations"'

describe("check-doc-nav", () => {
  it("maps /sessions to the shared sessions guide", () => {
    expect(guidesFor("/sessions")).toEqual(["admin-console/shared-sessions"])
  })

  it("holds back every wiki sub-route, including query strings, while its guide is unreleased", () => {
    expect(isHeldBack("/wiki/policy?view=people")).toBe(true)
    expect(isHeldBack("/wiki/operations/librarian")).toBe(true)
    expect(isHeldBack("/usage")).toBe(false)
    expect(
      findNavFailures([{ href: "/wiki/graph", label: "Knowledge Graph" }], ["/wiki"], () => null, SIDEBAR),
    ).toEqual([])
  })

  it("parses sidebar entries and Enterprise routes", () => {
    const entries = parseNavEntries('{ href: "/evals", label: "Evaluations" }, { href: "/usage", label: "Usage" }')
    expect(entries).toEqual([
      { href: "/evals", label: "Evaluations" },
      { href: "/usage", label: "Usage" },
    ])
    const routes = parseEnterpriseRoutes(
      'export const ENTERPRISE_NAV_ROUTES: ReadonlyArray<X> = [\n  { href: "/evals", feature: "evaluations" },\n  { href: "/wiki", feature: "wikiExample" },\n]',
    )
    expect(routes).toEqual(["/evals", "/wiki"])
    expect(isEnterpriseRoute("/wiki/policy?view=people", routes)).toBe(true)
    expect(isEnterpriseRoute("/usage", routes)).toBe(false)
  })

  it("reports an unmapped route and a missing guide", () => {
    const failures = findNavFailures(
      [
        { href: "/nowhere", label: "Nowhere" },
        { href: "/usage", label: "Usage" },
      ],
      [],
      () => null,
      SIDEBAR,
    )
    expect(failures).toEqual([
      "Nowhere (/nowhere) — no route mapping in check-doc-nav.ts",
      "Usage (/usage) — missing guide page admin-console/usage-and-limits",
    ])
  })

  it("requires an Enterprise label on the guide of an Enterprise route", () => {
    const unlabelled = findNavFailures(
      [{ href: "/evals", label: "Evaluations" }],
      ["/evals"],
      () => "# Evaluations",
      SIDEBAR,
    )
    expect(unlabelled).toEqual([
      "Evaluations (/evals) — Enterprise route but admin-console/evaluations has no Enterprise label",
    ])
    const labelled = findNavFailures(
      [{ href: "/evals", label: "Evaluations" }],
      ["/evals"],
      () => "> **Enterprise Edition only.** Evaluations need a licence.",
      SIDEBAR,
    )
    expect(labelled).toEqual([])
  })

  it("reports a mapped guide that the webdocs sidebar does not list", () => {
    const failures = findNavFailures([{ href: "/usage", label: "Usage" }], [], () => "# Usage", '"admin-console/wiki"')
    expect(failures).toContain("Usage (/usage) — admin-console/usage-and-limits is not in the webdocs sidebar")
  })

  it("reports required pages the webdocs sidebar must keep", () => {
    expect(findNavFailures([], [], () => "", "")).toHaveLength(2)
  })

  it("passes on the repository", () => {
    expect(runCli(join(import.meta.dir, ".."))).toBe(0)
  })
})
