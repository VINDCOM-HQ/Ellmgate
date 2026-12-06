import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  describeMcpToolDiscovery,
  describeMcpDiscoveryHealth,
  describeMcpToolInventory,
  describeMcpToolsColumn,
  type McpToolDiscoveryResponse,
} from "./mcp-tool-discovery-outcome"
import type { McpServerDiscoverySummary } from "./mcp-server-types"

function ok(overrides: Record<string, unknown> = {}): McpToolDiscoveryResponse {
  return {
    ok: true,
    status: 200,
    body: {
      data: {
        status: "synced",
        added: [],
        removed: [],
        notObserved: [],
        definitionDrift: [],
        descriptionDrift: [],
        rejected: [],
        flaggedDescriptions: [],
        unchanged: 0,
        truncated: false,
        ...overrides,
      },
    },
  }
}

function failed(status: number, code: string): McpToolDiscoveryResponse {
  return {
    ok: false,
    status,
    body: { error: { code, message: "leaky upstream detail from api.example.invalid", status } },
  }
}

describe("describeMcpToolDiscovery — a successful run", () => {
  test("names how many tools were added and says they are offered straight away", () => {
    const report = describeMcpToolDiscovery("context7", ok({ added: ["a", "b", "c"] }))
    expect(report.tone).toBe("success")
    expect(report.message).toContain("context7")
    expect(report.message).toContain("3")
    expect(report.message).toContain("New tools are offered straight away")
    expect(report.message.toLowerCase()).not.toContain("pending")
  })

  test("a run that changed nothing is reported as unchanged rather than as a failure", () => {
    const report = describeMcpToolDiscovery("context7", ok({ unchanged: 7 }))
    expect(report.tone).toBe("success")
    expect(report.message).toContain("7")
    expect(report.needsAttention).toBe(false)
  })

  test("a run that observed no tool at all is a warning, because the server is still unusable", () => {
    const report = describeMcpToolDiscovery("context7", ok())
    expect(report.tone).toBe("warning")
    expect(report.needsAttention).toBe(true)
  })

  test("removals and rejected tools are reported rather than hidden", () => {
    const report = describeMcpToolDiscovery(
      "github",
      ok({ added: ["a"], removed: ["b"], rejected: [{ toolName: "c" }] }),
    )
    expect(report.message).toContain("1 removed")
    expect(report.message).toContain("1 rejected")
    expect(report.needsAttention).toBe(true)
  })

  test("a truncated catalogue is called out, so an admin knows the listing is partial", () => {
    const report = describeMcpToolDiscovery("github", ok({ added: ["a"], truncated: true }))
    expect(report.message.toLowerCase()).toContain("truncated")
    expect(report.needsAttention).toBe(true)
  })
})

describe("describeMcpToolDiscovery — a failed run", () => {
  test("a per-user server without an observation credential asks the admin for one", () => {
    const report = describeMcpToolDiscovery("GitHub", failed(409, "awaiting_credential"))
    expect(report.tone).toBe("warning")
    expect(report.needsAttention).toBe(true)
    expect(report.message).toContain("GitHub")
    expect(report.message.toLowerCase()).toContain("observation credential")
  })

  test("only the missing-observation-credential failure asks for one, so no other failure opens a credential box", () => {
    expect(describeMcpToolDiscovery("GitHub", failed(409, "awaiting_credential")).needsObservationCredential).toBe(true)
    for (const code of [
      "not_found",
      "not_remote",
      "invalid_slug",
      "observer_unresolved",
      "blocked_target",
      "auth_required",
      "unreachable",
      "protocol_error",
    ]) {
      expect(describeMcpToolDiscovery("github", failed(502, code)).needsObservationCredential).toBe(false)
    }
    expect(describeMcpToolDiscovery("context7", ok({ added: ["a"] })).needsObservationCredential).toBe(false)
  })

  test("every documented failure is reported to the admin rather than passing silently", () => {
    const codes = [
      "not_found",
      "not_remote",
      "invalid_slug",
      "awaiting_credential",
      "observer_unresolved",
      "blocked_target",
      "auth_required",
      "unreachable",
      "protocol_error",
    ]
    for (const code of codes) {
      const report = describeMcpToolDiscovery("github", failed(502, code))
      expect(report.message.length).toBeGreaterThan(0)
      expect(report.tone === "error" || report.tone === "warning").toBe(true)
      expect(report.needsAttention).toBe(true)
    }
  })

  test("the console speaks its own copy and never relays the upstream error text", () => {
    for (const code of ["auth_required", "unreachable", "protocol_error", "nonsense_code"]) {
      const report = describeMcpToolDiscovery("github", failed(502, code))
      expect(report.message).not.toContain("leaky upstream detail")
      expect(report.message).not.toContain("api.example.invalid")
    }
  })

  test("an unrecognised failure still reports, so nothing fails silently", () => {
    const report = describeMcpToolDiscovery("github", { ok: false, status: 500, body: null })
    expect(report.tone).toBe("error")
    expect(report.needsAttention).toBe(true)
    expect(report.message).toContain("github")
  })

  test("the codes the console answers are exactly the codes the endpoint can raise", () => {
    const endpoint = readFileSync(
      join((import.meta as ImportMeta & { dir: string }).dir, "../../server/mcp-discovery.ts"),
      "utf8",
    )
    const declared = /export const mcpDiscoveryErrorCodes = \[([\s\S]*?)\] as const/.exec(endpoint)?.[1] ?? ""
    const codes = [...declared.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] as string)
    expect(codes.length).toBeGreaterThan(0)
    const source = readFileSync(
      join((import.meta as ImportMeta & { dir: string }).dir, "mcp-tool-discovery-outcome.ts"),
      "utf8",
    )
    for (const code of codes) expect(source).toContain(`${code}:`)
  })
})

describe("describeMcpDiscoveryHealth — an administrator sees a failing sweep without reading a log", () => {
  const NOW = new Date("2026-09-11T09:00:00.000Z")

  function summary(overrides: Partial<McpServerDiscoverySummary> = {}): McpServerDiscoverySummary {
    return {
      status: "synced",
      syncError: null,
      lastSyncedAt: "2026-09-11T08:00:00.000Z",
      lastAttemptedAt: "2026-09-11T08:00:00.000Z",
      nextAttemptAt: "2026-09-11T14:00:00.000Z",
      consecutiveFailureCount: 0,
      ...overrides,
    }
  }

  test("a healthy server shows no extra badge, because nothing needs attention", () => {
    expect(describeMcpDiscoveryHealth({ discovery: summary(), credentialMode: "tenant_shared", now: NOW })).toBeNull()
  })

  test("a failing server says so, in red, with the console-authored reason", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({
        status: "error",
        syncError: "Could not reach the MCP endpoint",
        lastSyncedAt: null,
        consecutiveFailureCount: 3,
        nextAttemptAt: "2026-09-11T09:20:00.000Z",
      }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.label).toBe("Discovery failing")
    expect(view?.badgeClass).toBe("badge-red")
    expect(view?.needsAttention).toBe(true)
    expect(view?.title).toContain("Could not reach the MCP endpoint")
    expect(view?.title).toContain("3")
  })

  test("the failure tells the administrator the console is still trying, and roughly when", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({
        status: "error",
        syncError: "Could not reach the MCP endpoint",
        consecutiveFailureCount: 2,
        nextAttemptAt: "2026-09-11T09:20:00.000Z",
      }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.title).toContain("tries again")
    expect(view?.title).toContain("20 minutes")
  })

  test("a retry already due reads as about to happen rather than as a negative wait", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({
        status: "error",
        syncError: "Could not reach the MCP endpoint",
        consecutiveFailureCount: 9,
        nextAttemptAt: "2026-09-11T08:59:00.000Z",
      }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.title).toContain("shortly")
    expect(view?.title).not.toContain("-")
  })

  test("a refused credential on a shared-credential server is its own message", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({
        status: "awaiting_credential",
        syncError: "The MCP endpoint rejected the discovery credential",
        consecutiveFailureCount: 1,
      }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.label).toBe("Credential refused")
    expect(view?.badgeClass).toBe("badge-red")
    expect(view?.needsAttention).toBe(true)
  })

  test("a per-user OAuth server is not reported as failing, because the console is not meant to list it", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "awaiting_credential", lastSyncedAt: null, consecutiveFailureCount: 4 }),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(view?.label).toBe("Listed per person")
    expect(view?.badgeClass).toBe("badge-amber")
    expect(view?.needsAttention).toBe(false)
  })

  test("a per-user OAuth server with no listing says a sign-in fills it, not that it can never be filled", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "awaiting_credential", lastSyncedAt: null }),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(view?.title).toContain("signs in")
    expect(view?.title).not.toContain("cannot list its tools")
  })

  test("a per-user OAuth server an administrator has already observed shows no badge", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "synced", lastSyncedAt: "2026-09-10T08:00:00.000Z" }),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(view).toBeNull()
  })

  test("a server that has never been attempted reads as queued, not as broken", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "pending", lastSyncedAt: null, lastAttemptedAt: null, nextAttemptAt: null }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.label).toBe("Discovery queued")
    expect(view?.badgeClass).toBe("badge-amber")
    expect(view?.needsAttention).toBe(false)
    expect(view?.title).toContain("automatically")
  })

  test("a missing discovery summary reads as queued rather than as healthy", () => {
    expect(describeMcpDiscoveryHealth({ discovery: null, credentialMode: "none", now: NOW })?.label).toBe(
      "Discovery queued",
    )
    expect(describeMcpDiscoveryHealth({ discovery: undefined, credentialMode: "none", now: NOW })?.label).toBe(
      "Discovery queued",
    )
  })

  test("an unrecognised status is reported as needing attention rather than assumed healthy", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "who-knows" as McpServerDiscoverySummary["status"], lastSyncedAt: null }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.needsAttention).toBe(true)
  })

  test("no upstream text and no credential can reach the badge", () => {
    const view = describeMcpDiscoveryHealth({
      discovery: summary({ status: "error", syncError: null, consecutiveFailureCount: 1 }),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(view?.title).not.toContain("null")
    expect(view?.title.length).toBeGreaterThan(0)
  })
})

describe("describeMcpToolInventory — freshness rides with the count", () => {
  test("a listed server says when it was last listed and when it is checked next", () => {
    const view = describeMcpToolInventory(12, {
      discovery: {
        status: "synced",
        syncError: null,
        lastSyncedAt: "2026-09-11T08:00:00.000Z",
        lastAttemptedAt: "2026-09-11T08:00:00.000Z",
        nextAttemptAt: "2026-09-11T14:00:00.000Z",
        consecutiveFailureCount: 0,
      },
      now: new Date("2026-09-11T09:00:00.000Z"),
    })
    expect(view.title).toContain("1 hour ago")
    expect(view.title).toContain("5 hours")
  })

  test("the count copy no longer tells an administrator to press a button", () => {
    expect(describeMcpToolInventory(0).title).not.toContain("Refresh")
    expect(describeMcpToolInventory(0).title).toContain("automatically")
  })
})

describe("describeMcpToolInventory — what the list says before anyone has discovered anything", () => {
  test("a server with no tool at all reads as not discovered and invites the admin to act", () => {
    const view = describeMcpToolInventory(0)
    expect(view.label).toBe("Not discovered")
    expect(view.badgeClass).toBe("badge-amber")
    expect(view.title.length).toBeGreaterThan(0)
  })

  test("a discovered server reads as a plain count", () => {
    expect(describeMcpToolInventory(1).label).toBe("1 tool")
    expect(describeMcpToolInventory(12).label).toBe("12 tools")
    expect(describeMcpToolInventory(12).badgeClass).toBe("badge-gray")
  })

  test("a missing count is treated as not discovered rather than as zero-looking-fine", () => {
    expect(describeMcpToolInventory(undefined).label).toBe("Not discovered")
    expect(describeMcpToolInventory(null).label).toBe("Not discovered")
  })
})

describe("describeMcpToolsColumn — one row, one readable line", () => {
  const NOW = new Date("2026-09-11T09:00:00.000Z")

  function summary(overrides: Partial<McpServerDiscoverySummary> = {}): McpServerDiscoverySummary {
    return {
      status: "synced",
      syncError: null,
      lastSyncedAt: "2026-09-11T08:00:00.000Z",
      lastAttemptedAt: "2026-09-11T08:00:00.000Z",
      nextAttemptAt: "2026-09-11T14:00:00.000Z",
      consecutiveFailureCount: 0,
      ...overrides,
    }
  }

  test("a healthy listed server carries the count alone", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 12,
      discovery: summary(),
      credentialMode: "tenant_shared",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["12 tools"])
  })

  test("a per-user OAuth server says why there is no list, and does not also say there is none", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 0,
      discovery: summary({ status: "awaiting_credential", lastSyncedAt: null }),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["Listed per person"])
  })

  test("a failing server with nothing listed says it is failing, not that it is empty", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 0,
      discovery: summary({ status: "error", syncError: "Could not reach the MCP endpoint", lastSyncedAt: null }),
      credentialMode: "none",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["Discovery failing"])
  })

  test("a server that has tools and is now failing keeps both facts, because both matter", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 7,
      discovery: summary({ status: "error", syncError: "Could not reach the MCP endpoint" }),
      credentialMode: "none",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["7 tools", "Discovery failing"])
  })

  test("a queued server says queued rather than not discovered", () => {
    const badges = describeMcpToolsColumn({
      toolCount: undefined,
      discovery: null,
      credentialMode: "none",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["Discovery queued"])
  })

  test("every badge carries the tooltip that explains it", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 7,
      discovery: summary({ status: "error", syncError: "Could not reach the MCP endpoint" }),
      credentialMode: "none",
      now: NOW,
    })
    for (const badge of badges) {
      expect(badge.title.length).toBeGreaterThan(0)
      expect(badge.badgeClass.startsWith("badge-")).toBe(true)
    }
  })

  test("no label in this column is long enough to wrap the cell onto a second line", () => {
    const labels = [
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "awaiting_credential", lastSyncedAt: null }),
        credentialMode: "per_user_oauth",
        now: NOW,
      }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "error", syncError: "x", lastSyncedAt: null }),
        credentialMode: "none",
        now: NOW,
      }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "awaiting_credential", syncError: "x" }),
        credentialMode: "none",
        now: NOW,
      }),
      ...describeMcpToolsColumn({ toolCount: undefined, discovery: null, credentialMode: "none", now: NOW }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "synced" }),
        credentialMode: "none",
        now: NOW,
      }),
    ].map((badge) => badge.label)
    for (const label of labels) expect(label.length).toBeLessThanOrEqual(18)
  })

  test("an inventory view reports whether anything was ever listed", () => {
    expect(describeMcpToolInventory(0).discovered).toBe(false)
    expect(describeMcpToolInventory(3).discovered).toBe(true)
  })

  test("the count of listed tools is the badge that leads to the tools, because the count is what is read", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 47,
      discovery: summary(),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(badges.map((badge) => badge.label)).toEqual(["47 tools"])
    expect(badges[0].opensToolAccess).toBe(true)
  })

  test("the badge says what selecting it does, so the destination is known before it is clicked", () => {
    const [count] = describeMcpToolsColumn({
      toolCount: 47,
      discovery: summary(),
      credentialMode: "per_user_oauth",
      now: NOW,
    })
    expect(count.title.toLowerCase()).toContain("select")
    expect(count.title.toLowerCase()).toContain("offered")
  })

  test("a badge standing in for an absent list leads nowhere, because there is nothing there to govern", () => {
    const absent = [
      ...describeMcpToolsColumn({ toolCount: undefined, discovery: null, credentialMode: "none", now: NOW }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "awaiting_credential", lastSyncedAt: null }),
        credentialMode: "per_user_oauth",
        now: NOW,
      }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "error", syncError: "Could not reach the MCP endpoint", lastSyncedAt: null }),
        credentialMode: "none",
        now: NOW,
      }),
      ...describeMcpToolsColumn({
        toolCount: 0,
        discovery: summary({ status: "synced" }),
        credentialMode: "none",
        now: NOW,
      }),
    ]
    expect(absent.length).toBeGreaterThanOrEqual(4)
    for (const badge of absent) expect(badge.opensToolAccess).toBe(false)
  })

  test("a server that has tools and is also failing offers the tools and not the failure", () => {
    const badges = describeMcpToolsColumn({
      toolCount: 7,
      discovery: summary({ status: "error", syncError: "Could not reach the MCP endpoint" }),
      credentialMode: "none",
      now: NOW,
    })
    expect(badges.map((badge) => [badge.label, badge.opensToolAccess])).toEqual([
      ["7 tools", true],
      ["Discovery failing", false],
    ])
  })
})
