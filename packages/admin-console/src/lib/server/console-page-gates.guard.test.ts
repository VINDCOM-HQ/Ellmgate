import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pagePermissions, pageRequirement } from "#lib/console-page-access.ts"
import { PACKAGE_ROOT, SIGNED_IN, routeInventory, type RouteGate } from "./console-route-inventory.test-support"

type Shell = { readonly reason: string; readonly proof?: { readonly file: string; readonly pattern: RegExp } }

const PAGE_SHELLS: Readonly<Record<string, Shell>> = {
  "identity-provider/+page.server.ts": {
    reason: "returns only whether a provider is saved, and only to platform readers",
  },
  "personas/+page.server.ts": { reason: "page shell; persona data comes from gated APIs" },
  "pricing/+page.server.ts": { reason: "page shell; pricing data comes from gated APIs" },
  "wiki/review/+page.server.ts": {
    reason: "HiveMind review queue; ABAC decides per reviewer and the queue reports allowed=false otherwise",
  },
  "wiki/audit/+page.server.ts": {
    reason: "loadWikiAudit requires manage_knowledge",
  },
}

const SERVER_LOAD = /(?:^|\/)\+(?:page|layout)\.server\.ts$/

function pathnameOf(file: string): string {
  const directory = file.replace(SERVER_LOAD, "")
  return `/${directory
    .split("/")
    .filter((segment) => segment.length > 0 && !/^\(.*\)$/.test(segment))
    .join("/")}`
}

function loadRequirements(gate: RouteGate): readonly (readonly string[])[] | null {
  if (gate.kind !== "permission") return null
  return gate.handlers.filter((handler) => handler.method === "GET").flatMap((handler) => handler.requirements)
}

const inventory = routeInventory()

const gatedLoads = inventory
  .filter((gate) => SERVER_LOAD.test(gate.file))
  .flatMap((gate) => {
    const requirement = pageRequirement(pathnameOf(gate.file))
    return requirement?.kind === "permission" ? [{ gate, page: requirement.item }] : []
  })

describe("console page gates", () => {
  it("finds the gated server loads", () => {
    expect(gatedLoads.length).toBeGreaterThan(10)
  })

  it("enforces at least the page's own permission in every gated page's server load", () => {
    const weaker = gatedLoads.flatMap(({ gate, page }) => {
      if (PAGE_SHELLS[gate.file]) return []
      const allowed = new Set(pagePermissions(page))
      const requirements = loadRequirements(gate)
      if (requirements === null || requirements.length === 0) return [`${gate.file}: no permission check`]
      return requirements
        .filter((requirement) => requirement.some((permission) => permission === SIGNED_IN || !allowed.has(permission)))
        .map(
          (requirement) =>
            `${gate.file}: accepts ${requirement.join(" | ")}; the page needs ${[...allowed].join(" | ")}`,
        )
    })
    expect(weaker).toEqual([])
  })

  it("keeps every page shell exemption current and proven", () => {
    const files = new Set(gatedLoads.map(({ gate }) => gate.file))
    const stale = Object.keys(PAGE_SHELLS).filter((file) => !files.has(file))
    const unproven = Object.entries(PAGE_SHELLS).flatMap(([file, shell]) => {
      if (!shell.proof) return []
      const text = readFileSync(join(PACKAGE_ROOT, shell.proof.file), "utf8")
      return shell.proof.pattern.test(text) ? [] : [file]
    })
    expect({ stale, unproven }).toEqual({ stale: [], unproven: [] })
  })
})
