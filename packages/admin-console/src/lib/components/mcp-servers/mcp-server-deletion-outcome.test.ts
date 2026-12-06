import { describe, expect, test } from "bun:test"
import { describeMcpServerDeletion } from "#lib/components/mcp-servers/mcp-server-deletion-outcome.ts"

function ok(data: Record<string, unknown>) {
  return { ok: true, status: 200, body: { data } }
}

function refused(status: number, code?: string) {
  return { ok: false, status, body: { error: { code: code ?? "invalid_request", message: "refused", status } } }
}

function purged(overrides: Record<string, unknown> = {}) {
  return ok({
    credentialPurge: "purged",
    credentialsPurged: 3,
    principalsAffected: 2,
    upstreamRevocation: "succeeded",
    upstreamRevocationReason: null,
    upstreamTokensRevoked: 4,
    upstreamTokensFailed: 0,
    ...overrides,
  })
}

describe("describeMcpServerDeletion — a refused delete", () => {
  test("says the server was NOT deleted when the gateway could not be asked", () => {
    const report = describeMcpServerDeletion("github", refused(503, "mcp_credential_purge_unavailable"))
    expect(report.deleted).toBe(false)
    expect(report.tone).toBe("error")
    expect(report.needsAttention).toBe(true)
    expect(report.message).toContain("github")
    expect(report.message).toContain("NOT deleted")
    expect(report.message).toContain("Nothing has changed")
  })

  test("says the same for an unreadable gateway answer", () => {
    const report = describeMcpServerDeletion("github", refused(502, "mcp_credential_purge_unusable"))
    expect(report.deleted).toBe(false)
    expect(report.message).toContain("NOT deleted")
  })

  test("still reports a refusal it has no copy for, rather than staying silent", () => {
    for (const response of [refused(403), refused(404), refused(500, "something_else")]) {
      const report = describeMcpServerDeletion("github", response)
      expect(report.deleted).toBe(false)
      expect(report.tone).toBe("error")
      expect(report.message.length).toBeGreaterThan(0)
    }
  })

  test("never renders the server's own error text", () => {
    const report = describeMcpServerDeletion("github", {
      ok: false,
      status: 500,
      body: { error: "relation mcp_user_credentials does not exist", code: "mcp_credential_purge_unavailable" },
    })
    expect(report.message).not.toContain("mcp_user_credentials")
  })
})

describe("describeMcpServerDeletion — a completed delete", () => {
  test("names how many credentials went and whose they were", () => {
    const report = describeMcpServerDeletion("github", purged())
    expect(report.deleted).toBe(true)
    expect(report.tone).toBe("success")
    expect(report.message).toContain("3 stored credentials")
    expect(report.message).toContain("2 people")
  })

  test("says plainly when nobody had connected", () => {
    const report = describeMcpServerDeletion(
      "github",
      purged({ credentialsPurged: 0, principalsAffected: 0, upstreamRevocation: "not_attempted" }),
    )
    expect(report.deleted).toBe(true)
    expect(report.tone).toBe("success")
    expect(report.message).toContain("No user had stored a credential")
  })

  test("uses the singular for a single credential and a single person", () => {
    const report = describeMcpServerDeletion("github", purged({ credentialsPurged: 1, principalsAffected: 1 }))
    expect(report.message).toContain("1 stored credential belonging to 1 person")
  })

  test("tells the admin to finish the job at the provider when upstream revocation failed", () => {
    const report = describeMcpServerDeletion(
      "github",
      purged({ upstreamRevocation: "failed", upstreamTokensFailed: 2 }),
    )
    expect(report.deleted).toBe(true)
    expect(report.tone).toBe("warning")
    expect(report.needsAttention).toBe(true)
    expect(report.message).toContain("2 tokens")
    expect(report.message).toContain("provider's own console")
  })

  test("tells the admin the same when no upstream revocation was possible at all", () => {
    const report = describeMcpServerDeletion(
      "github",
      purged({ upstreamRevocation: "not_attempted", upstreamRevocationReason: "no_revocation_endpoint" }),
    )
    expect(report.tone).toBe("warning")
    expect(report.message).toContain("provider's own console")
  })

  test("does not nag about the provider when nothing was stored to revoke", () => {
    const report = describeMcpServerDeletion(
      "github",
      purged({ credentialsPurged: 0, principalsAffected: 0, upstreamRevocation: "not_attempted" }),
    )
    expect(report.message).not.toContain("provider's own console")
  })

  test("flags a deployment with no gateway rather than implying credentials were purged", () => {
    const report = describeMcpServerDeletion(
      "github",
      ok({ credentialPurge: "skipped", credentialPurgeReason: "gateway_not_configured" }),
    )
    expect(report.deleted).toBe(true)
    expect(report.tone).toBe("warning")
    expect(report.message).toContain("No gateway is configured")
  })

  test("treats a body without a purge report as a plain delete rather than throwing", () => {
    const report = describeMcpServerDeletion("github", { ok: true, status: 200, body: {} })
    expect(report.deleted).toBe(true)
    expect(report.message).toContain("github was deleted")
  })
})
