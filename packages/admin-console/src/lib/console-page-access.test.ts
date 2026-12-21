import { describe, expect, it } from "bun:test"
import { readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { BUILT_IN_ROLES, builtInRole } from "./built-in-roles"
import { consolePageAllowed, pageRequirement } from "./console-page-access"
import { sidebarNav } from "./sidebar-nav"
import { License } from "@vindcom/platform-core/schemas/license"

const ROUTES = join(import.meta.dir, "..", "routes")

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return pages(path)
    if (name !== "+page.svelte") return []
    const route = `/${relative(ROUTES, dir).replaceAll("\\", "/")}`
    return [route === "/" ? "/" : route.replace(/\/$/, "")]
  })
}

const DISK_PAGES = pages(ROUTES)
  .filter((route) => !route.includes("[..."))
  .map((route) => route.replaceAll(/\[[^\]]+\]/g, "sample"))

const MOUNTED_PAGES = [
  ...new Set(
    sidebarNav
      .map((item) => new URL(item.href, "http://localhost").pathname)
      .filter((pathname) => License.enterpriseNavRouteFor(pathname) !== null && !DISK_PAGES.includes(pathname)),
  ),
]

const PAGES = [...DISK_PAGES, ...MOUNTED_PAGES]

function openable(name: string): string[] {
  const flags = { ...(builtInRole(name)?.permissions ?? {}) }
  return PAGES.filter((page) => consolePageAllowed(page, flags)).sort()
}

const SIGNED_IN_PAGES = PAGES.filter((page) => pageRequirement(page)?.kind === "signed_in").sort()

describe("console page access", () => {
  it("gates the Community audit log on view_audit_trail", () => {
    expect(consolePageAllowed("/audit-log", { view_audit_trail: true })).toBe(true)
    expect(consolePageAllowed("/audit-log", { view_observability_dashboards: true })).toBe(false)
    expect(consolePageAllowed("/audit-log", {})).toBe(false)
  })

  it("maps every console page to a permission or a signed-in reason (deny by default)", () => {
    expect(PAGES.filter((page) => pageRequirement(page) === null)).toEqual([])
    expect(consolePageAllowed("/not-a-console-page", { console_access: true })).toBe(false)
  })

  it("lets the Global Administrator open every page", () => {
    expect(openable("Global Administrator")).toEqual([...PAGES].sort())
  })

  it("lets the Global Reader open every page except sections reserved for administrators", () => {
    const open = new Set(openable("Global Reader"))
    expect(PAGES.filter((page) => !open.has(page)).sort()).toEqual([
      "/releases",
      "/wiki/audit",
      "/wiki/review",
    ])
  })

  it("lets the Audit Reader open only the audit trail, logs and signed-in pages", () => {
    expect(openable("Audit Reader")).toEqual(
      [...SIGNED_IN_PAGES, "/audit-log", "/audit-trail", "/observability/logs", "/observability/traces/sample"].sort(),
    )
  })

  it.each([
    [
      "Security Administrator",
      ["/security", "/policies", "/sandbox-policies", "/advisor", "/shadow-ai", "/audit-log", "/audit-trail"],
    ],
    ["User Administrator", ["/users", "/departments", "/roles"]],
    ["Device Administrator", ["/device-enrollment", "/agents"]],
    ["AI Administrator", ["/models", "/personas", "/mcp-servers", "/web-search", "/evals", "/bot-hosts", "/roles"]],
    ["Usage & Billing Administrator", ["/usage", "/gateway-ops", "/departments", "/roles"]],
    ["Knowledge Administrator", ["/wiki/review", "/wiki/audit", "/roles"]],
  ] as const)("lets the %s open its own pages and no platform pages", (name, own) => {
    const open = openable(name)
    for (const page of own) expect(open).toContain(page)
    for (const page of ["/license", "/settings", "/identity-provider"]) {
      expect(open).not.toContain(page)
    }
  })

  it("keeps every administrator out of pages for other areas", () => {
    expect(openable("AI Administrator")).not.toContain("/security")
    expect(openable("Security Administrator")).not.toContain("/models")
    expect(openable("Device Administrator")).not.toContain("/users")
    expect(openable("User Administrator")).not.toContain("/device-enrollment")
  })

  it("lets User and Developer open nothing behind a permission", () => {
    for (const role of BUILT_IN_ROLES.filter((candidate) => candidate.kind === "end_user")) {
      expect(openable(role.name)).toEqual(SIGNED_IN_PAGES)
    }
  })
})

describe("sealed-content route", () => {
  it("is described as the redirect it is, not a viewer", () => {
    const requirement = pageRequirement("/observability/sealed-content")
    expect(requirement?.kind).toBe("signed_in")
    const reason = requirement?.kind === "signed_in" ? requirement.reason : ""
    expect(reason).not.toMatch(/viewer/i)
    expect(reason).toContain("redirects")
  })
})

describe("old Encryption & Keys route", () => {
  it("only redirects to Settings, which keeps the platform reader permission", () => {
    const requirement = pageRequirement("/encryption")
    expect(requirement?.kind).toBe("signed_in")
    const reason = requirement?.kind === "signed_in" ? requirement.reason : ""
    expect(reason).toContain("redirects")
    expect(reason).toContain("Settings")
    expect(sidebarNav.some((item) => item.href === "/encryption")).toBe(false)
    expect(consolePageAllowed("/settings", { view_configuration: true })).toBe(true)
    expect(consolePageAllowed("/settings", { manage_security: true })).toBe(false)
  })
})
