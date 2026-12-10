import { describe, expect, it } from "bun:test"
import type { ShadowAiFindingRow } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"
import { shadowAiExportFilename, shadowAiFindingsCsv } from "./shadow-ai-export.ts"

const ROW: ShadowAiFindingRow = {
  hostname: "dev-laptop",
  platform: "linux",
  userEmail: "dev@example.test",
  userName: "Dev, Person",
  componentId: "cli.ollama.ollama",
  catalogueId: "cli.ollama.ollama",
  name: "Ollama CLI",
  vendor: "Ollama",
  source: "cli_tool",
  version: "0.12.6",
  verdict: "unapproved",
  enforcement: "not_enforceable",
  gaps: [],
  routes: ["mdm", "edr"],
  status: "risk_accepted",
  statusReason: '=HYPERLINK("http://x.test") "pilot"',
  statusExpiresAt: "2027-01-31T00:00:00.000Z",
  needsAction: false,
  firstSeenAt: "2026-11-01T00:00:00.000Z",
  lastSeenAt: "2026-12-08T00:00:00.000Z",
  lastScannedAt: "2026-12-08T00:00:00.000Z",
}

describe("Shadow AI findings CSV", () => {
  it("writes a header and one quoted, formula-safe line per finding", () => {
    const lines = shadowAiFindingsCsv([ROW]).split("\r\n")
    expect(lines[0]).toBe(
      "device,platform,user_email,user_name,component_id,catalogue_id,name,vendor,source,version,verdict,enforcement,enforcement_gaps,remediation_routes,status,status_reason,status_expires_at,needs_action,first_seen_at,last_seen_at,last_scanned_at",
    )
    expect(lines[1]).toContain('"Dev, Person"')
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://x.test"") ""pilot"""`)
    expect(lines[1]).toContain(",mdm edr,risk_accepted,")
    expect(lines[1]).toContain(",no,")
    expect(lines[2]).toBe("")
  })

  it("neutralises formula prefixes in device-reported names", () => {
    const csv = shadowAiFindingsCsv([{ ...ROW, name: "+cmd|' /C calc'!A0", hostname: "@host" }])
    expect(csv).toContain(",'+cmd|' /C calc'!A0,")
    expect(csv.split("\r\n")[1]?.startsWith("'@host,")).toBe(true)
  })

  it("writes only the header when nothing matches", () => {
    expect(shadowAiFindingsCsv([]).split("\r\n").filter(Boolean)).toHaveLength(1)
  })

  it("names the file after the scope and the day", () => {
    const at = new Date("2026-12-08T10:00:00.000Z")
    expect(shadowAiExportFilename("all", at)).toBe("shadow-ai-findings-2026-12-08.csv")
    expect(shadowAiExportFilename("needs_action", at)).toBe("shadow-ai-needs-action-2026-12-08.csv")
  })
})
