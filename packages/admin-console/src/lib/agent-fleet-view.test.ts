import { describe, expect, it } from "bun:test"
import {
  CONNECTION_STATUSES,
  REVOKED_VIEW,
  connectionStatusView,
  countCleanableOffline,
  countConnections,
  formatCost,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatTokens,
  formatUptime,
  pluralize,
} from "./agent-fleet-view"
import { agentUpdateStatusView } from "./agent-update-status"

const NOW = Date.parse("2026-12-09T12:00:00.000Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()

describe("connectionStatusView", () => {
  it("uses the same badge colours as the update statuses for the same meaning", () => {
    expect(connectionStatusView("online")).toMatchObject({ label: "Online", variant: "green" })
    expect(connectionStatusView("stale")).toMatchObject({ label: "Stale", variant: "amber" })
    expect(connectionStatusView("offline")).toMatchObject({ label: "Offline", variant: "gray" })
    expect(REVOKED_VIEW).toMatchObject({ label: "Revoked", variant: "red" })
    expect(connectionStatusView("online").variant).toBe(agentUpdateStatusView("up_to_date").variant)
    expect(REVOKED_VIEW.variant).toBe(agentUpdateStatusView("update_required").variant)
  })

  it("lists the connection statuses in severity order", () => {
    expect(CONNECTION_STATUSES).toEqual(["online", "stale", "offline"])
  })
})

describe("countConnections", () => {
  it("counts every agent by connection, integrations included", () => {
    const rows = [{ s: "online" }, { s: "online" }, { s: "stale" }, { s: "offline" }] as const
    expect(countConnections(rows, (row) => row.s)).toEqual({ total: 4, online: 2, stale: 1, offline: 1 })
    expect(countConnections([], () => "online")).toEqual({ total: 0, online: 0, stale: 0, offline: 0 })
  })
})

describe("countCleanableOffline", () => {
  it("skips integrations, revoked devices and connected devices", () => {
    const rows = [
      { agentType: "desktop", revokedAt: null, s: "offline" },
      { agentType: "integration", revokedAt: null, s: "offline" },
      { agentType: "tui", revokedAt: "2026-12-01T00:00:00.000Z", s: "offline" },
      { agentType: "tui", revokedAt: null, s: "online" },
    ] as const
    expect(countCleanableOffline(rows, (row) => row.s)).toBe(1)
  })
})

describe("formatRelativeTime", () => {
  it("describes recent times compactly", () => {
    expect(formatRelativeTime(null, NOW)).toBe("Never")
    expect(formatRelativeTime(ago(3_000), NOW)).toBe("Just now")
    expect(formatRelativeTime(ago(45_000), NOW)).toBe("45s ago")
    expect(formatRelativeTime(ago(12 * 60_000), NOW)).toBe("12m ago")
    expect(formatRelativeTime(ago(5 * 3_600_000), NOW)).toBe("5h ago")
    expect(formatRelativeTime(ago(3 * 86_400_000), NOW)).toBe("3d ago")
  })

  it("falls back to a date for old times and never shows a negative age", () => {
    expect(formatRelativeTime(ago(90 * 86_400_000), NOW)).toBe(formatDate(ago(90 * 86_400_000)))
    expect(formatRelativeTime(new Date(NOW + 60_000).toISOString(), NOW)).toBe("Just now")
    expect(formatRelativeTime("not a date", NOW)).toBe("Unknown")
  })
})

describe("formatDateTime", () => {
  it("formats one consistent medium date and short time", () => {
    expect(formatDateTime("2026-12-09T10:54:08.000Z", "en-GB")).toBe(
      new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
        new Date("2026-12-09T10:54:08.000Z"),
      ),
    )
    expect(formatDateTime(null)).toBe("Never")
    expect(formatDateTime("nope")).toBe("Unknown")
  })
})

describe("number formats", () => {
  it("formats uptime, tokens, cost and plurals", () => {
    expect(formatUptime(42)).toBe("42s")
    expect(formatUptime(600)).toBe("10m")
    expect(formatUptime(3_660)).toBe("1h 1m")
    expect(formatUptime(90_000)).toBe("1d 1h")
    expect(formatUptime(-5)).toBe("0s")
    expect(formatTokens(999)).toBe("999")
    expect(formatTokens(12_400)).toBe("12.4K")
    expect(formatTokens(3_200_000)).toBe("3.2M")
    expect(formatCost(250_000_000)).toBe("$2.50")
    expect(pluralize(1, "agent", "agents")).toBe("1 agent")
    expect(pluralize(3, "agent", "agents")).toBe("3 agents")
  })
})
