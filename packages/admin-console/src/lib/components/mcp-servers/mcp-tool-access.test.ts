import { describe, expect, test } from "bun:test"
import {
  buildTenantDefaultGrantPayload,
  describeMcpBulkDecisionOutcome,
  describeMcpGrantSaveOutcome,
  describeMcpToolDecisionOutcome,
  describeMcpToolDescription,
  describeMcpToolOffer,
  describeMcpToolReviewActions,
  describeMcpToolRowState,
  describeMcpToolSeverity,
  describeMcpAnnotationTrust,
  describeMcpToolState,
  mcpAccessChoiceBadgeClass,
  mcpAccessSelectionIsUnsaved,
  mcpToolAccessIsWithheld,
  mcpToolApprovalPermitsOffer,
  mcpToolNeedsReview,
  resolveMcpToolOffer,
  MCP_SERVER_ACCESS_CHOICES,
  MCP_TOOL_ACCESS_CHOICES,
  MCP_TOOL_DESCRIPTION_LIMIT,
  readTenantDefaultCataloguePin,
  readTenantDefaultServerEffect,
  readTenantDefaultToolEffects,
  summariseMcpToolAccess,
  type McpServerGrantRow,
  type McpToolGrantRow,
  type McpToolRow,
} from "./mcp-tool-access"

const SERVER = "11110000-0000-4000-8000-0000000000b1"
const OTHER_SERVER = "11110000-0000-4000-8000-0000000000b2"
const TOOL_A = "11110000-0000-4000-8000-0000000000c1"
const TOOL_B = "11110000-0000-4000-8000-0000000000c2"

function tool(id: string, overrides: Partial<McpToolRow> = {}): McpToolRow {
  return {
    id,
    toolName: "create_issue",
    wireName: "github__create_issue",
    title: null,
    description: null,
    injectionSignals: [],
    annotations: { readOnlyHint: null, destructiveHint: null, idempotentHint: null, openWorldHint: null },
    requiresUserInteraction: false,
    definitionHash: "a".repeat(64),
    approvedDefinitionHash: "a".repeat(64),
    previousDefinitionHash: null,
    driftKind: null,
    driftDetectedAt: null,
    shadowingSuspected: false,
    approvalState: "approved",
    removedAt: null,
    ...overrides,
  }
}

function serverGrant(overrides: Partial<McpServerGrantRow> = {}): McpServerGrantRow {
  return {
    id: "grant-1",
    principalType: "tenant_default",
    effect: "allow",
    enabled: true,
    mcpServerId: SERVER,
    pinnedCatalogueVersion: 3,
    ...overrides,
  }
}

function toolGrant(overrides: Partial<McpToolGrantRow> = {}): McpToolGrantRow {
  return {
    id: "tool-grant-1",
    principalType: "tenant_default",
    effect: "deny",
    enabled: true,
    mcpToolId: TOOL_A,
    ...overrides,
  }
}

describe("describeMcpToolState — the approval state, and nothing but the approval state", () => {
  test("an approved definition says the definition was accepted, never that the tool is offered", () => {
    const display = describeMcpToolState("approved")
    expect(display.label).toBe("Definition accepted")
    expect(mcpToolApprovalPermitsOffer("approved")).toBe(true)
  })

  test("no approval-state label claims a tool is offered, because approval is not access", () => {
    for (const state of [
      "pending",
      "approved",
      "blocked",
      "drifted",
      "pending_description_review",
      "withdrawn",
      "something_new",
    ]) {
      expect(describeMcpToolState(state).label).not.toBe("Offered")
    }
  })

  test("an approved definition points the reader at the access rule for who may call it", () => {
    expect(describeMcpToolState("approved").title).toContain("access rule")
  })

  test("a drifted tool says the contract moved and that it is withheld", () => {
    const display = describeMcpToolState("drifted")
    expect(display.label).toBe("Definition changed")
    expect(display.title).toContain("withheld")
    expect(mcpToolApprovalPermitsOffer("drifted")).toBe(false)
    expect(mcpToolNeedsReview("drifted")).toBe(true)
  })

  test("every state the schema allows has copy of its own", () => {
    for (const state of ["pending", "approved", "blocked", "drifted", "pending_description_review", "withdrawn"]) {
      expect(describeMcpToolState(state).label).not.toBe("Unknown")
    }
  })

  test("a state the console does not recognise is withheld, never assumed safe", () => {
    expect(describeMcpToolState("something_new").label).toBe("Unknown")
    expect(mcpToolApprovalPermitsOffer("something_new")).toBe(false)
  })
})

describe("resolveMcpToolOffer — the effective outcome, resolved the way the gateway resolves it", () => {
  test("an approved tool on an allowed server is offered", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "inherit", serverEffect: "allow" })).toBe(
      "offered",
    )
  })

  test("an approved tool an administrator denied is not offered, whatever its approval state says", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "deny", serverEffect: "allow" })).toBe(
      "tool_denied",
    )
  })

  test("a per-tool deny beats a per-tool allow and a server allow, exactly as enforcement does", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "deny", serverEffect: "allow" })).toBe(
      "tool_denied",
    )
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "allow", serverEffect: "deny" })).toBe(
      "server_denied",
    )
  })

  test("a server denied for the whole tenant withholds a tool nobody denied by name", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "inherit", serverEffect: "deny" })).toBe(
      "server_denied",
    )
  })

  test("no tenant-wide grant is reported as that, not as a denial somebody made", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "inherit", serverEffect: "inherit" })).toBe(
      "no_tenant_grant",
    )
  })

  test("an explicit per-tool allow reaches a server with no tenant-wide grant of its own", () => {
    expect(resolveMcpToolOffer({ approvalState: "approved", toolEffect: "allow", serverEffect: "inherit" })).toBe(
      "offered",
    )
  })

  test("a blocked tool is never offered, even where the access rules allow it", () => {
    expect(resolveMcpToolOffer({ approvalState: "blocked", toolEffect: "allow", serverEffect: "allow" })).toBe(
      "tool_blocked",
    )
  })

  test("every state that needs review withholds the tool", () => {
    for (const approvalState of ["drifted", "pending_description_review", "pending"]) {
      expect(resolveMcpToolOffer({ approvalState, toolEffect: "allow", serverEffect: "allow" })).toBe("awaiting_review")
    }
  })

  test("a withdrawn tool and an unrecognised state are both withheld, never assumed safe", () => {
    expect(resolveMcpToolOffer({ approvalState: "withdrawn", toolEffect: "allow", serverEffect: "allow" })).toBe(
      "withdrawn",
    )
    expect(resolveMcpToolOffer({ approvalState: "something_new", toolEffect: "allow", serverEffect: "allow" })).toBe(
      "state_unrecognised",
    )
  })

  test("only one outcome in the whole set reads as offered", () => {
    const outcomes = [
      "offered",
      "tool_denied",
      "server_denied",
      "no_tenant_grant",
      "tool_blocked",
      "awaiting_review",
      "withdrawn",
      "state_unrecognised",
    ] as const
    const offered = outcomes.filter((outcome) => describeMcpToolOffer(outcome).label === "Offered")
    expect(offered).toEqual(["offered"])
    for (const outcome of outcomes.filter((entry) => entry !== "offered")) {
      expect(describeMcpToolOffer(outcome).label.startsWith("Not offered")).toBe(true)
    }
  })

  test("each withholding outcome names the mechanism doing it, so the two are never read as one", () => {
    expect(describeMcpToolOffer("tool_denied").label).toContain("access denied")
    expect(describeMcpToolOffer("tool_blocked").label).toContain("tool blocked")
    expect(describeMcpToolOffer("server_denied").label).toContain("server denied")
    expect(describeMcpToolOffer("no_tenant_grant").label).toContain("no tenant grant")
  })

  test("a deny is never dressed in a colour softer than a denial", () => {
    for (const outcome of ["tool_denied", "server_denied", "no_tenant_grant", "tool_blocked"] as const) {
      expect(describeMcpToolOffer(outcome).badgeClass).toBe("badge-red")
    }
    expect(describeMcpToolOffer("offered").badgeClass).toBe("badge-green")
  })
})

describe("describeMcpToolRowState — what one row has to say out loud", () => {
  const saved = { savedToolEffect: "inherit", savedServerEffect: "allow" } as const

  test("an approved tool with a tool-level deny does not read as offered", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "deny",
      serverEffect: "allow",
      savedToolEffect: "deny",
      savedServerEffect: "allow",
    })
    expect(row.offered).toBe(false)
    expect(row.offer.label).toBe("Not offered · access denied")
    expect(row.offer.badgeClass).toBe("badge-red")
    expect(row.unsaved).toBeNull()
  })

  test("the approval state survives beside the outcome, so a denied tool still shows its definition", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "deny",
      serverEffect: "allow",
      savedToolEffect: "deny",
      savedServerEffect: "allow",
    })
    expect(row.definition?.label).toBe("Definition accepted")
  })

  test("a drifted tool that is also denied reports both, never only the one", () => {
    const row = describeMcpToolRowState({
      approvalState: "drifted",
      toolEffect: "deny",
      serverEffect: "allow",
      savedToolEffect: "deny",
      savedServerEffect: "allow",
    })
    expect(row.offer.label).toBe("Not offered · access denied")
    expect(row.definition?.label).toBe("Definition changed")
  })

  test("drift is never lost while a tool is allowed either", () => {
    const row = describeMcpToolRowState({
      approvalState: "drifted",
      toolEffect: "allow",
      serverEffect: "allow",
      savedToolEffect: "allow",
      savedServerEffect: "allow",
    })
    expect(row.offer.label).toBe("Not offered · awaiting review")
    expect(row.definition?.label).toBe("Definition changed")
  })

  test("a state that is its own reason is said once, not twice over", () => {
    for (const approvalState of ["blocked", "withdrawn", "something_new"]) {
      const row = describeMcpToolRowState({
        approvalState,
        toolEffect: "allow",
        serverEffect: "allow",
        savedToolEffect: "allow",
        savedServerEffect: "allow",
      })
      expect(row.definition).toBeNull()
    }
  })

  test("choosing a deny changes the row at once, before anything is saved", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "deny",
      serverEffect: "allow",
      ...saved,
    })
    expect(row.offered).toBe(false)
    expect(row.offer.label).toBe("Not offered · access denied")
  })

  test("an unsaved choice says it is unsaved, and says what clients are still getting", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "deny",
      serverEffect: "allow",
      ...saved,
    })
    expect(row.unsaved?.label).toBe("Not saved yet")
    expect(row.unsaved?.title).toContain("Offered")
    expect(row.unsaved?.title).toContain("Save access")
  })

  test("a saved choice never carries the unsaved marker", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "inherit",
      serverEffect: "allow",
      ...saved,
    })
    expect(row.unsaved).toBeNull()
    expect(row.offer.label).toBe("Offered")
  })

  test("a selection that lands on the same outcome is still reported as unsaved", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "allow",
      serverEffect: "allow",
      ...saved,
    })
    expect(row.offered).toBe(true)
    expect(row.unsaved?.label).toBe("Not saved yet")
  })

  test("withdrawing the server tenant-wide marks every row it moves as unsaved", () => {
    const row = describeMcpToolRowState({
      approvalState: "approved",
      toolEffect: "inherit",
      serverEffect: "deny",
      ...saved,
    })
    expect(row.offer.label).toBe("Not offered · server denied")
    expect(row.unsaved?.title).toContain("Offered")
  })

  test("a blocked tool is not reported as unsaved, because blocking is already in force", () => {
    const row = describeMcpToolRowState({
      approvalState: "blocked",
      toolEffect: "inherit",
      serverEffect: "allow",
      ...saved,
    })
    expect(row.unsaved).toBeNull()
    expect(row.offer.label).toBe("Not offered · tool blocked")
  })
})

describe("mcpAccessSelectionIsUnsaved", () => {
  test("nothing touched is nothing to save", () => {
    expect(
      mcpAccessSelectionIsUnsaved({
        serverEffect: "allow",
        savedServerEffect: "allow",
        toolEffects: { [TOOL_A]: "deny" },
        savedToolEffects: { [TOOL_A]: "deny" },
        liveToolIds: [TOOL_A],
      }),
    ).toBe(false)
  })

  test("a tool an administrator just denied is unsaved", () => {
    expect(
      mcpAccessSelectionIsUnsaved({
        serverEffect: "allow",
        savedServerEffect: "allow",
        toolEffects: { [TOOL_A]: "deny" },
        savedToolEffects: {},
        liveToolIds: [TOOL_A],
      }),
    ).toBe(true)
  })

  test("a tenant-wide choice an administrator just moved is unsaved", () => {
    expect(
      mcpAccessSelectionIsUnsaved({
        serverEffect: "deny",
        savedServerEffect: "allow",
        toolEffects: {},
        savedToolEffects: {},
        liveToolIds: [TOOL_A],
      }),
    ).toBe(true)
  })

  test("a stale entry for a tool this server no longer has is not something to save", () => {
    expect(
      mcpAccessSelectionIsUnsaved({
        serverEffect: "allow",
        savedServerEffect: "allow",
        toolEffects: { [TOOL_B]: "deny" },
        savedToolEffects: {},
        liveToolIds: [TOOL_A],
      }),
    ).toBe(false)
  })
})

describe("describeMcpAnnotationTrust", () => {
  test("an untrusted or unset server says its hints cannot lower the risk", () => {
    expect(describeMcpAnnotationTrust("untrusted")).toContain("not trusted")
    expect(describeMcpAnnotationTrust(undefined)).toContain("not trusted")
    expect(describeMcpAnnotationTrust("other")).toContain("not trusted")
  })

  test("a trusted server says its hints set the risk", () => {
    expect(describeMcpAnnotationTrust("trusted")).toContain("are trusted")
  })
})

describe("describeMcpToolSeverity", () => {
  test("an untrusted server's tool reads as destructive and says its hints were not trusted", () => {
    const display = describeMcpToolSeverity({ level: "destructive", reason: "annotations_untrusted" })
    expect(display.label).toBe("Destructive")
    expect(display.badgeClass).toBe("badge-red")
    expect(display.title).toContain("not trusted")
  })

  test("a trusted read only hint is honoured", () => {
    const display = describeMcpToolSeverity({ level: "read", reason: "annotation_read_only" })
    expect(display.label).toBe("Read only")
    expect(display.title).toContain("trusted")
  })

  test("a trusted non-destructive hint reads as a write, not as safe", () => {
    expect(describeMcpToolSeverity({ level: "unknown", reason: "annotation_not_destructive" }).label).toBe("Writes")
  })

  test("a trusted server that sent no destructive hint is read as destructive", () => {
    const display = describeMcpToolSeverity({ level: "destructive", reason: "annotation_destructive" })
    expect(display.label).toBe("Destructive")
    expect(display.title).toContain("no hint")
  })

  test("an administrator override names itself", () => {
    const display = describeMcpToolSeverity({ level: "forced", reason: "admin_override" })
    expect(display.label).toBe("Always asks")
    expect(display.title).toContain("administrator")
    expect(describeMcpToolSeverity({ level: "read", reason: "admin_override" }).title).toContain("administrator")
  })

  test("a missing or unrecognised severity reads as destructive", () => {
    expect(describeMcpToolSeverity(undefined).label).toBe("Destructive")
    expect(describeMcpToolSeverity({ level: "harmless", reason: "annotation_read_only" }).label).toBe("Destructive")
  })

  test("no severity copy uses a dash as punctuation", () => {
    for (const severity of [
      { level: "destructive", reason: "annotations_untrusted" },
      { level: "read", reason: "annotation_read_only" },
      { level: "unknown", reason: "annotation_not_destructive" },
      { level: "destructive", reason: "annotation_destructive" },
      { level: "forced", reason: "admin_override" },
    ]) {
      const display = describeMcpToolSeverity(severity)
      expect(`${display.label} ${display.title}`).not.toMatch(/[–—]/)
    }
  })
})

describe("reading the tenant default out of the grant rows", () => {
  test("a seeded allow row reads as available to everyone", () => {
    expect(readTenantDefaultServerEffect([serverGrant()], SERVER)).toBe("allow")
  })

  test("no row at all reads as inherit, which is deny by default", () => {
    expect(readTenantDefaultServerEffect([], SERVER)).toBe("inherit")
  })

  test("a deny row reads as deny", () => {
    expect(readTenantDefaultServerEffect([serverGrant({ effect: "deny" })], SERVER)).toBe("deny")
  })

  test("another server's row is never read as this server's default", () => {
    expect(readTenantDefaultServerEffect([serverGrant({ mcpServerId: OTHER_SERVER })], SERVER)).toBe("inherit")
  })

  test("a narrower principal's row is never mistaken for the tenant default", () => {
    expect(readTenantDefaultServerEffect([serverGrant({ principalType: "department" })], SERVER)).toBe("inherit")
    expect(readTenantDefaultToolEffects([toolGrant({ principalType: "user" })])).toEqual({})
  })

  test("the pin comes from the row rather than being guessed", () => {
    expect(readTenantDefaultCataloguePin([serverGrant({ pinnedCatalogueVersion: 9 })], SERVER)).toBe(9)
    expect(readTenantDefaultCataloguePin([], SERVER)).toBeNull()
  })

  test("a per-tool deny is read back as a deny", () => {
    expect(readTenantDefaultToolEffects([toolGrant()])).toEqual({ [TOOL_A]: "deny" })
  })
})

describe("buildTenantDefaultGrantPayload", () => {
  test("names the tenant default principal and no other", () => {
    const payload = buildTenantDefaultGrantPayload({
      mcpServerId: SERVER,
      serverEffect: "allow",
      pinnedCatalogueVersion: 3,
      toolEffects: {},
      liveToolIds: [TOOL_A],
    })
    expect(payload.principal).toEqual({ principalType: "tenant_default" })
    expect(payload.mcpServerId).toBe(SERVER)
    expect(payload.serverEffect).toBe("allow")
    expect(payload.pinnedCatalogueVersion).toBe(3)
  })

  test("sends only the tools an administrator actually decided, so the default stays the default", () => {
    const payload = buildTenantDefaultGrantPayload({
      mcpServerId: SERVER,
      serverEffect: "allow",
      pinnedCatalogueVersion: 3,
      toolEffects: { [TOOL_A]: "deny", [TOOL_B]: "inherit" },
      liveToolIds: [TOOL_A, TOOL_B],
    })
    expect(payload.toolGrants).toEqual([{ mcpToolId: TOOL_A, effect: "deny" }])
  })

  test("a tool that is no longer on this server is never sent, so the write cannot be refused for it", () => {
    const payload = buildTenantDefaultGrantPayload({
      mcpServerId: SERVER,
      serverEffect: "allow",
      pinnedCatalogueVersion: 3,
      toolEffects: { [TOOL_A]: "deny", [TOOL_B]: "deny" },
      liveToolIds: [TOOL_A],
    })
    expect(payload.toolGrants).toEqual([{ mcpToolId: TOOL_A, effect: "deny" }])
  })

  test("a deny survives a round trip through the reader", () => {
    const payload = buildTenantDefaultGrantPayload({
      mcpServerId: SERVER,
      serverEffect: "allow",
      pinnedCatalogueVersion: 3,
      toolEffects: readTenantDefaultToolEffects([toolGrant()]),
      liveToolIds: [TOOL_A],
    })
    expect(payload.toolGrants).toEqual([{ mcpToolId: TOOL_A, effect: "deny" }])
  })
})

describe("mcpToolAccessIsWithheld", () => {
  test("a server denied tenant-wide withholds a tool that was allowed by name", () => {
    expect(mcpToolAccessIsWithheld({ toolEffect: "allow", serverEffect: "deny" })).toBe(true)
  })

  test("an explicit allow on the tool is enough where the server merely inherits", () => {
    expect(mcpToolAccessIsWithheld({ toolEffect: "allow", serverEffect: "inherit" })).toBe(false)
  })

  test("following a server that nobody granted is a withholding, not an allow", () => {
    expect(mcpToolAccessIsWithheld({ toolEffect: "inherit", serverEffect: "inherit" })).toBe(true)
  })
})

describe("summariseMcpToolAccess", () => {
  test("a server available to everyone offers its approved tools and denies the ones named", () => {
    const summary = summariseMcpToolAccess({
      tools: [tool(TOOL_A), tool(TOOL_B, { toolName: "delete_repo" })],
      serverEffect: "allow",
      toolEffects: { [TOOL_B]: "deny" },
    })
    expect(summary).toEqual({ offered: 1, denied: 1, awaitingReview: 0, blocked: 0 })
  })

  test("a drifted tool counts as awaiting review and is never counted as offered", () => {
    const summary = summariseMcpToolAccess({
      tools: [tool(TOOL_A, { approvalState: "drifted" })],
      serverEffect: "allow",
      toolEffects: {},
    })
    expect(summary.offered).toBe(0)
    expect(summary.awaitingReview).toBe(1)
  })

  test("with the tenant default removed, nothing is offered tenant-wide", () => {
    const summary = summariseMcpToolAccess({
      tools: [tool(TOOL_A)],
      serverEffect: "inherit",
      toolEffects: {},
    })
    expect(summary.offered).toBe(0)
    expect(summary.denied).toBe(1)
  })

  test("a removed tool is counted nowhere", () => {
    const summary = summariseMcpToolAccess({
      tools: [tool(TOOL_A, { removedAt: "2026-09-01T00:00:00.000Z" })],
      serverEffect: "allow",
      toolEffects: {},
    })
    expect(summary).toEqual({ offered: 0, denied: 0, awaitingReview: 0, blocked: 0 })
  })
})

describe("copy for the write paths", () => {
  test("a save says what happens next", () => {
    expect(describeMcpGrantSaveOutcome({ ok: true, status: 200, body: {} }).tone).toBe("success")
  })

  test("a server with no catalogue is told to discover first rather than shown a raw error", () => {
    const report = describeMcpGrantSaveOutcome({ ok: false, status: 422, body: { code: "no_catalogue_to_pin" } })
    expect(report.tone).toBe("warning")
    expect(report.message).toContain("Refresh its tools")
  })

  test("a stale pin asks for a reload rather than silently retrying", () => {
    expect(
      describeMcpGrantSaveOutcome({ ok: false, status: 422, body: { code: "stale_catalogue_pin" } }).message,
    ).toContain("moved while you were editing")
  })

  test("no upstream or server error text is ever relayed", () => {
    const report = describeMcpGrantSaveOutcome({
      ok: false,
      status: 500,
      body: { error: "relation mcp_server_grant does not exist" },
    })
    expect(report.message).not.toContain("mcp_server_grant")
  })

  test("accepting a definition that changed again asks for a fresh read", () => {
    const report = describeMcpToolDecisionOutcome({
      ok: false,
      status: 409,
      body: { code: "hash_mismatch" },
      toolName: "create_issue",
      state: "approved",
    })
    expect(report.tone).toBe("warning")
    expect(report.message).toContain("changed again")
  })

  test("a bulk accept reports what it could not accept and why", () => {
    const report = describeMcpBulkDecisionOutcome({
      ok: true,
      status: 200,
      body: {
        data: {
          applied: [{ id: TOOL_A }],
          rejected: [{ id: TOOL_B, reason: "description_requires_individual_review" }],
        },
      },
    })
    expect(report.tone).toBe("warning")
    expect(report.message).toContain("read individually")
  })

  test("a clean bulk accept says how many moved", () => {
    const report = describeMcpBulkDecisionOutcome({
      ok: true,
      status: 200,
      body: { data: { applied: [{ id: TOOL_A }, { id: TOOL_B }], rejected: [] } },
    })
    expect(report).toEqual({ message: "Accepted 2 tool changes.", tone: "success" })
  })
})

describe("the per-tool controls an administrator has to be able to reach", () => {
  test("offers the three access choices in the order an administrator narrows them", () => {
    expect(MCP_TOOL_ACCESS_CHOICES.map((choice) => choice.value)).toEqual(["inherit", "allow", "deny"])
    expect(MCP_TOOL_ACCESS_CHOICES.map((choice) => choice.label)).toEqual([
      "Follows server",
      "Allow access",
      "Deny access",
    ])
  })

  test("the access labels name access and the review labels name the tool, so neither reads as the other", () => {
    for (const choice of MCP_TOOL_ACCESS_CHOICES) expect(choice.label).not.toContain("Block")
    for (const state of ["approved", "pending", "blocked", "drifted"]) {
      for (const action of describeMcpToolReviewActions(state)) {
        expect(action.label).not.toContain("Deny")
        expect(action.label).not.toBe("Block")
        expect(action.label).not.toBe("Unblock")
      }
    }
  })

  test("offers the same three choices for the whole server, worded for a tenant", () => {
    expect(MCP_SERVER_ACCESS_CHOICES.map((choice) => choice.value)).toEqual(["allow", "inherit", "deny"])
    expect(MCP_SERVER_ACCESS_CHOICES.map((choice) => choice.label)).toEqual([
      "Everyone",
      "Only a narrower grant",
      "No one",
    ])
  })

  test("marks the chosen option, and marks a denial in the denial colour", () => {
    expect(mcpAccessChoiceBadgeClass("deny", "deny")).toBe("badge-red")
    expect(mcpAccessChoiceBadgeClass("allow", "allow")).toBe("badge-green")
    expect(mcpAccessChoiceBadgeClass("inherit", "inherit")).toBe("badge-green")
  })

  test("leaves every option an administrator did not choose inert", () => {
    expect(mcpAccessChoiceBadgeClass("allow", "deny")).toBe("badge-gray")
    expect(mcpAccessChoiceBadgeClass("deny", "allow")).toBe("badge-gray")
    expect(mcpAccessChoiceBadgeClass("inherit", "deny")).toBe("badge-gray")
  })
})

describe("the review actions offered against one tool", () => {
  test("asks a tool awaiting review to be accepted or blocked", () => {
    const actions = describeMcpToolReviewActions("pending")
    expect(actions.map((action) => action.label)).toEqual(["Accept definition", "Block tool"])
    expect(actions.map((action) => action.decision)).toEqual(["approved", "blocked"])
  })

  test("asks a changed definition and changed wording the same question", () => {
    for (const state of ["drifted", "pending_description_review"]) {
      expect(describeMcpToolReviewActions(state).map((action) => action.label)).toEqual([
        "Accept definition",
        "Block tool",
      ])
    }
  })

  test("offers only an unblock against a blocked tool, so blocking is never a repeat click", () => {
    const actions = describeMcpToolReviewActions("blocked")
    expect(actions.map((action) => action.label)).toEqual(["Unblock tool"])
    expect(actions[0].decision).toBe("approved")
  })

  test("offers only a block against a working tool", () => {
    expect(describeMcpToolReviewActions("approved").map((action) => action.label)).toEqual(["Block tool"])
    expect(describeMcpToolReviewActions("withdrawn").map((action) => action.label)).toEqual(["Block tool"])
  })

  test("dresses the blocking action as the destructive one, and never the primary", () => {
    const blocking = describeMcpToolReviewActions("approved")[0]
    expect(blocking.buttonClass).toBe("btn-ghost-destructive")
    expect(describeMcpToolReviewActions("blocked")[0].buttonClass).toBe("btn-ghost")
    for (const state of ["approved", "pending", "blocked", "drifted"]) {
      for (const action of describeMcpToolReviewActions(state)) {
        expect(action.buttonClass).not.toContain("btn-primary")
      }
    }
  })
})

describe("the tool description, which is what pushed the controls off the panel", () => {
  test("keeps a short description whole", () => {
    const view = describeMcpToolDescription("Add a comment to an issue.")
    expect(view).toEqual({ text: "Add a comment to an issue.", full: "Add a comment to an issue.", truncated: false })
  })

  test("reports nothing to render when the server sent nothing", () => {
    expect(describeMcpToolDescription(null)).toBeNull()
    expect(describeMcpToolDescription(undefined)).toBeNull()
    expect(describeMcpToolDescription("   ")).toBeNull()
  })

  test("collapses the newlines a server wrote into its description", () => {
    const view = describeMcpToolDescription("Add a comment\n\n  to an issue.")
    expect(view?.text).toBe("Add a comment to an issue.")
  })

  test("cuts a long description down to something a row can hold", () => {
    const long = `${"word ".repeat(200)}end`
    const view = describeMcpToolDescription(long)
    expect(view?.truncated).toBe(true)
    expect(view?.text.length).toBeLessThanOrEqual(MCP_TOOL_DESCRIPTION_LIMIT + 3)
    expect(view?.text.endsWith("...")).toBe(true)
  })

  test("keeps the whole description for the hover, so nothing an administrator must read is lost", () => {
    const long = `${"word ".repeat(200)}end`
    const view = describeMcpToolDescription(long)
    expect(view?.full.endsWith("end")).toBe(true)
    expect(view?.full.length).toBeGreaterThan(MCP_TOOL_DESCRIPTION_LIMIT)
  })

  test("cuts at a word, never mid-word, when there is a word to cut at", () => {
    const view = describeMcpToolDescription(`${"word ".repeat(200)}end`, 20)
    expect(view?.text).toBe("word word word word...")
  })

  test("cuts an unbroken run of characters at the limit rather than running past it", () => {
    const view = describeMcpToolDescription("x".repeat(400), 20)
    expect(view?.text).toBe(`${"x".repeat(20)}...`)
  })
})
