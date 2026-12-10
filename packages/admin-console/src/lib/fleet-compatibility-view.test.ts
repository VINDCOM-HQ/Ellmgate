import { describe, expect, it } from "bun:test"
import {
  consoleUpdateNeeded,
  fleetNotice,
  fleetNoticeFingerprint,
  gatewayStatusView,
  noticeHref,
  readFleetCompatibility,
  type FleetCompatibility,
} from "./fleet-compatibility-view"

const CLEAN: FleetCompatibility = {
  adminConsole: { version: "1.1.0", comparable: true, consoleContract: 1, engineContract: 2 },
  gateways: [{ instanceId: "gw-1", version: "1.1.0", status: "up_to_date", lastSeenAt: "2026-12-09T00:00:00.000Z" }],
  clients: { update_required: 0, console_update_required: 0, update_available: 0, up_to_date: 3, unknown: 1, total: 4 },
  signals: [],
}

describe("readFleetCompatibility", () => {
  it("reads a valid response body", () => {
    expect(readFleetCompatibility({ data: CLEAN })).toEqual(CLEAN)
  })

  it("rejects a body with unexpected fields or statuses", () => {
    expect(readFleetCompatibility({ data: { ...CLEAN, extra: true } })).toBeNull()
    expect(
      readFleetCompatibility({ data: { ...CLEAN, gateways: [{ ...CLEAN.gateways[0], status: "update_required" }] } }),
    ).toBeNull()
    expect(readFleetCompatibility(null)).toBeNull()
  })
})

describe("gatewayStatusView", () => {
  it("uses the client status labels and colours", () => {
    expect(gatewayStatusView("update_available")).toEqual({ label: "Update available", variant: "blue" })
    expect(gatewayStatusView("console_update_required")).toEqual({ label: "Console update required", variant: "amber" })
    expect(gatewayStatusView("up_to_date")).toEqual({ label: "Up to date", variant: "green" })
    expect(gatewayStatusView("unknown")).toEqual({ label: "Unknown", variant: "gray" })
  })
})

describe("fleetNotice", () => {
  it("shows nothing when every part matches the console", () => {
    expect(fleetNotice(CLEAN)).toBeNull()
    expect(consoleUpdateNeeded(CLEAN)).toBe(false)
  })

  it("asks for a console update when clients or gateways are newer or devices sent unknown content", () => {
    const notice = fleetNotice({
      ...CLEAN,
      clients: { ...CLEAN.clients, console_update_required: 2 },
      signals: [
        {
          source: "audit_batch",
          reason: "audit_content_unknown",
          agentType: "tui",
          clientVersion: "1.2.0",
          seenCount: 1,
          lastSeenAt: "2026-12-09T00:00:00.000Z",
        },
      ],
      gateways: [
        {
          ...CLEAN.gateways[0],
          status: "console_update_required",
          instanceId: "gw-1",
          version: "1.2.0",
          lastSeenAt: "2026-12-09T00:00:00.000Z",
        },
      ],
    })
    expect(notice?.headline).toBe("Console update required")
    expect(notice?.findings.map((finding) => finding.text)).toEqual([
      "2 clients are newer than this console",
      "1 gateway is newer than this console",
      "Devices sent reports this console does not recognise",
    ])
    expect(notice?.findings.map((finding) => finding.target)).toEqual([
      { kind: "clients", filter: "console_update_required" },
      { kind: "versions" },
      { kind: "versions" },
    ])
  })

  it("names older gateways and clients that will not run without asking for a console update", () => {
    const notice = fleetNotice({
      ...CLEAN,
      clients: { ...CLEAN.clients, update_required: 1 },
      gateways: [
        { instanceId: "gw-1", version: "1.0.0", status: "update_available", lastSeenAt: "2026-12-09T00:00:00.000Z" },
      ],
    })
    expect(notice?.headline).toBe("Updates needed")
    expect(notice?.findings.map((finding) => finding.text)).toEqual([
      "1 client will not run until updated",
      "1 gateway is older than this console",
    ])
    expect(notice?.findings[0]).toMatchObject({
      action: "View clients",
      target: { kind: "clients", filter: "update_required" },
    })
  })

  it("keeps each finding to one short line with one action", () => {
    const notice = fleetNotice({
      ...CLEAN,
      clients: { ...CLEAN.clients, update_required: 3, console_update_required: 1 },
      gateways: [
        { instanceId: "gw-1", version: "1.0.0", status: "update_available", lastSeenAt: "2026-12-09T00:00:00.000Z" },
        { instanceId: "gw-2", version: "1.0.1", status: "update_available", lastSeenAt: "2026-12-09T00:00:00.000Z" },
      ],
    })
    expect(notice?.findings.map((finding) => finding.text)).toEqual([
      "3 clients will not run until updated",
      "1 client is newer than this console",
      "2 gateways are older than this console",
    ])
    for (const finding of notice?.findings ?? []) {
      expect(finding.text.length).toBeLessThan(60)
      expect(finding.text.endsWith(".")).toBe(false)
    }
  })

  it("does not raise a notice for clients that only have an update available", () => {
    expect(fleetNotice({ ...CLEAN, clients: { ...CLEAN.clients, update_available: 5 } })).toBeNull()
  })
})

describe("fleetNoticeFingerprint", () => {
  it("changes when a finding changes so a dismissed notice comes back", () => {
    const before = fleetNoticeFingerprint({ ...CLEAN, clients: { ...CLEAN.clients, update_required: 1 } })
    expect(fleetNoticeFingerprint({ ...CLEAN, clients: { ...CLEAN.clients, update_required: 1 } })).toBe(before)
    expect(fleetNoticeFingerprint({ ...CLEAN, clients: { ...CLEAN.clients, update_required: 2 } })).not.toBe(before)
  })
})

describe("noticeHref", () => {
  it("links each finding to the filtered fleet view", () => {
    expect(noticeHref({ kind: "clients", filter: "update_required" })).toBe("/agents?update=update_required")
    expect(noticeHref({ kind: "versions" })).toBe("/agents#deployment-versions")
  })
})
