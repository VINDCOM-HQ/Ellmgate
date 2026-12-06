import { describe, expect, it } from "bun:test"
import { formatStdioPreflightReport, type StdioPreflightRow } from "./mcp-stdio-preflight"

function row(overrides: Partial<StdioPreflightRow> = {}): StdioPreflightRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    tenantId: "00000000-0000-4000-8000-0000000000aa",
    tenantName: "Acme",
    name: "postgresql",
    originalName: null,
    type: "local",
    originalType: null,
    enabled: true,
    url: null,
    command: ["npx"],
    args: ["-y", "@modelcontextprotocol/server-postgres"],
    createdAt: "2026-01-01T00:00:00.000Z",
    archived: false,
    ...overrides,
  }
}

describe("mcp stdio pre-flight report", () => {
  it("preflight_report_lists_every_local_row", () => {
    const rows = Array.from({ length: 37 }, (_, index) =>
      row({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        name: `stdio-server-${index}`,
      }),
    )

    const report = formatStdioPreflightReport(rows)

    for (const entry of rows) {
      expect(report).toContain(entry.id)
      expect(report).toContain(entry.name)
    }
    expect(report).toContain("37")
  })

  it("names every consequence before it happens", () => {
    const report = formatStdioPreflightReport([row()])
    expect(report).toMatch(/archived/i)
    expect(report).toMatch(/disabled/i)
    expect(report).toMatch(/renamed/i)
    expect(report).toMatch(/recover/i)
    expect(report).toMatch(/never deleted/i)
  })

  it("shows the command an operator loses, so the replacement can be planned", () => {
    const report = formatStdioPreflightReport([row({ command: ["npx"], args: ["-y", "server-postgres"] })])
    expect(report).toContain("npx")
    expect(report).toContain("server-postgres")
  })

  it("groups by tenant so a report is readable in a deployment with more than one tenant row", () => {
    const report = formatStdioPreflightReport([
      row({ id: "00000000-0000-4000-8000-000000000001", tenantName: "Acme", name: "one" }),
      row({
        id: "00000000-0000-4000-8000-000000000002",
        tenantId: "00000000-0000-4000-8000-0000000000bb",
        tenantName: "Beta",
        name: "two",
      }),
    ])
    expect(report).toContain("Acme")
    expect(report).toContain("Beta")
    expect(report.indexOf("Acme")).toBeLessThan(report.indexOf("Beta"))
  })

  it("says plainly that nothing will change when there is nothing to archive", () => {
    const report = formatStdioPreflightReport([])
    expect(report).toMatch(/no stdio/i)
    expect(report).toMatch(/nothing/i)
  })

  it("reports rows the migration has already archived, using the preserved original name and type", () => {
    const report = formatStdioPreflightReport([
      row({
        name: "postgresql-archived-0000abcd",
        originalName: "postgresql",
        type: "remote",
        originalType: "local",
        enabled: false,
        archived: true,
      }),
    ])
    expect(report).toContain("postgresql")
    expect(report).toMatch(/already archived/i)
  })

  it("carries no secret material", () => {
    const report = formatStdioPreflightReport([row()])
    expect(report).not.toMatch(/secret|token|password|api[_-]?key/i)
  })
})
