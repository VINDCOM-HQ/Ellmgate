import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: AuditEventList } = await import("./AuditEventList.svelte")

const ROUTES = join(import.meta.dir, "..", "..", "..", "routes")

describe("AuditEventList", () => {
  const html = render(AuditEventList, { props: {} }).body

  it("offers the time, actor, action and source filters", () => {
    for (const label of [">From</label>", ">To</label>", ">Actor</label>", ">Action</label>"])
      expect(html).toContain(label)
    expect(html).toContain('class="filter-bar"')
    expect(html).toContain('aria-haspopup="listbox"')
    expect(html).toContain("<span>Source</span>")
    expect(html).toContain(">Apply</button>")
    expect(html).not.toContain("<select")
    const source = readFileSync(join(import.meta.dir, "AuditEventList.svelte"), "utf8")
    expect(source).toContain('{ value: "", label: "Any source" }')
    expect(source).toContain("AUDIT_SOURCE_LABELS[source]")
  })

  it("offers a harness activity filter for triggers, the improvement loop and lessons", () => {
    expect(html).toContain("<span>Activity</span>")
    const source = readFileSync(join(import.meta.dir, "AuditEventList.svelte"), "utf8")
    expect(source).toContain('{ value: "", label: "Any activity" }')
    expect(source).toContain("HARNESS_AUDIT_ACTIVITY_LABELS[activity]")
  })

  it("starts from the filters it is given", () => {
    const filtered = render(AuditEventList, {
      props: { initialFilters: { from: "", to: "", actor: "", action: "", source: "", activity: "harness_triggers" } },
    }).body
    expect(filtered).toContain("Harness triggers")
  })

  it("is read-only: it lists events and has no edit or delete control", () => {
    for (const header of [
      ">Time</th>",
      ">Actor</th>",
      ">Source</th>",
      ">Action</th>",
      ">Resource</th>",
      ">IP address</th>",
    ]) {
      expect(html).toContain(header)
    }
    expect(html).not.toMatch(/delete|remove|edit/i)
  })

  it("shows the actor label from the audit list and never the raw actor id", () => {
    const source = readFileSync(join(import.meta.dir, "AuditEventList.svelte"), "utf8")
    expect(source).toContain("entry.actor.label")
    expect(source).not.toContain("entry.actorId")
  })

  it("shows a friendly label for known actions and keeps the raw action visible", () => {
    const source = readFileSync(join(import.meta.dir, "AuditEventList.svelte"), "utf8")
    expect(source).toContain("auditActionLabel(entry.action)")
    expect(source).toContain("{entry.action}")
  })

  it("reads from the audit list API only", () => {
    const source = readFileSync(join(import.meta.dir, "AuditEventList.svelte"), "utf8")
    expect(source).toContain("auditLogListUrl(")
    expect(source).not.toMatch(/method:\s*"(POST|PUT|PATCH|DELETE)"/)
  })
})

describe("audit pages", () => {
  it("renders the list on the Community Audit Log page with no licence gate", () => {
    const page = readFileSync(join(ROUTES, "audit-log", "+page.svelte"), "utf8")
    expect(page).toContain("<AuditEventList")
    expect(page).not.toMatch(/requireEnterprisePage|LicenseFeatureGate|auditTrail/)
  })

  it("reuses the same list on the Enterprise Audit Trail page", () => {
    const page = readFileSync(join(ROUTES, "audit-trail", "+page.svelte"), "utf8")
    expect(page).toContain("<AuditEventList")
    const server = readFileSync(join(ROUTES, "audit-trail", "+page.server.ts"), "utf8")
    expect(server).toContain('requireEnterprisePage(event, "auditTrail"')
  })
})
