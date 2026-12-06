import { describe, it, expect } from "bun:test"
import {
  ENGINE_UNREACHABLE_REVOCATION_CODE,
  REVOCATION_ENGINE_CODES,
  REVOCATION_UNCONFIRMED_CODE,
  engineUnreachableRevocation,
  isRevocable,
  readRevocation,
  readRevocationRefusal,
  revocationConfirmation,
  revocationRefusalMessage,
  revokedNotice,
} from "./revocation"

describe("the revocation refusal vocabulary", () => {
  it("names every code the engine's revocation leg can emit", () => {
    expect([...REVOCATION_ENGINE_CODES]).toEqual([
      "mcp_policy_stale",
      "mcp_server_unknown",
      "mcp_server_unidentified",
      "mcp_gateway_unreachable",
      "mcp_gateway_unauthenticated",
      "mcp_revocation_denied",
      "mcp_revocation_rate_limited",
      "mcp_revocation_unavailable",
      "mcp_revocation_rejected",
      "mcp_revocation_unusable",
    ])
  })

  it("never resolves a message from the object prototype", () => {
    for (const code of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(revocationRefusalMessage(code)).toBeUndefined()
    }
  })

  it("gives every code its own sentence and never mentions the admin console", () => {
    const codes = [...REVOCATION_ENGINE_CODES, ENGINE_UNREACHABLE_REVOCATION_CODE]
    const messages = codes.map((code) => revocationRefusalMessage(code))
    expect(new Set(messages).size).toBe(codes.length)
    for (const message of messages) {
      expect(typeof message).toBe("string")
      expect((message ?? "").toLowerCase()).not.toContain("admin console")
    }
  })

  it("every refusal states that nothing was revoked, so a failure is never read as a success", () => {
    for (const code of REVOCATION_ENGINE_CODES) {
      const message = (revocationRefusalMessage(code) ?? "").toLowerCase()
      expect(message).toMatch(/nothing was revoked|still stored|nothing changed/)
    }
  })
})

describe("reading the engine's answer", () => {
  it("a 204 is a confirmed revocation", () => {
    expect(readRevocation(204, "jira")).toEqual({
      ok: true,
      revocation: { serverName: "jira", nothingStored: false },
    })
  })

  it("nothing stored is honest rather than a claimed revocation", () => {
    const outcome = readRevocationRefusal(
      404,
      { error: { code: "mcp_credential_not_found", message: "x", status: 404 } },
      "jira",
      "mcp_credential_not_found",
    )
    if (!outcome.ok) throw new Error("nothing stored is not a refusal")
    expect(outcome.revocation.nothingStored).toBe(true)
    expect(revokedNotice(outcome.revocation)).not.toBe(revokedNotice({ serverName: "jira", nothingStored: false }))
    expect(revokedNotice(outcome.revocation).toLowerCase()).toContain("nothing was revoked")
    expect(revokedNotice(outcome.revocation).toLowerCase()).not.toContain("deleted")
    expect(revokedNotice({ serverName: "jira", nothingStored: false }).toLowerCase()).toContain("every client")
  })

  it("a success other than 204 is refused rather than read as a revocation", () => {
    for (const status of [200, 201, 202]) {
      const outcome = readRevocation(status, "jira")
      expect(outcome.ok).toBe(false)
      if (outcome.ok) throw new Error("unreachable")
      expect(outcome.refusal.code).toBe(REVOCATION_UNCONFIRMED_CODE)
    }
  })

  it("the engine's code is read from the header first, then the body", () => {
    const fromHeader = readRevocationRefusal(
      403,
      { error: { code: "mcp_revocation_rejected", message: "x", status: 403 } },
      "jira",
      "mcp_revocation_denied",
    )
    if (fromHeader.ok) throw new Error("expected a refusal")
    expect(fromHeader.refusal.code).toBe("mcp_revocation_denied")

    const fromBody = readRevocationRefusal(
      403,
      { error: { code: "mcp_revocation_denied", message: "x", status: 403 } },
      "jira",
    )
    if (fromBody.ok) throw new Error("expected a refusal")
    expect(fromBody.refusal.code).toBe("mcp_revocation_denied")
  })

  it("nothing the engine or the gateway wrote is ever rendered", () => {
    const prose = "vault statement failed at mcp_user_credentials.sql:214"
    const outcome = readRevocationRefusal(
      403,
      { error: { code: "mcp_revocation_denied", message: prose, status: 403 } },
      "jira",
    )
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.message).not.toContain(prose)
    expect(JSON.stringify(outcome)).not.toContain(prose)
  })

  it("a code this version does not know still refuses in this extension's own words", () => {
    const outcome = readRevocationRefusal(
      418,
      { error: { code: "mcp_revocation_teapot", message: "teapot", status: 418 } },
      "jira",
    )
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.message).not.toContain("teapot")
    expect(outcome.refusal.message.toLowerCase()).toContain("nothing was revoked")
  })

  it("an engine that does not answer is its own refusal", () => {
    const outcome = engineUnreachableRevocation()
    if (outcome.ok) throw new Error("expected a refusal")
    expect(outcome.refusal.code).toBe(ENGINE_UNREACHABLE_REVOCATION_CODE)
    expect(outcome.refusal.message.toLowerCase()).toContain("nothing was revoked")
  })
})

describe("revoking a stored sign-in", () => {
  it("only a server that could hold a credential is offered revocation", () => {
    expect(isRevocable("ready")).toBe(true)
    expect(isRevocable("unavailable")).toBe(true)
    expect(isRevocable("needsAuth")).toBe(false)
    expect(isRevocable("stale")).toBe(false)
    expect(isRevocable("unreachable")).toBe(false)
  })

  it("the confirmation names the blast radius", () => {
    const prompt = revocationConfirmation("jira")
    expect(prompt.message).toContain("jira")
    const lower = prompt.message.toLowerCase()
    expect(lower).toContain("revoke")
    expect(lower).toContain("every client")
    expect(lower).toContain("sign in again")
    expect(prompt.confirm.toLowerCase()).toContain("revoke")
    expect(prompt.cancel.toLowerCase()).not.toContain("revoke")
  })

  it("a completed revocation never describes itself as withholding", () => {
    for (const nothingStored of [true, false]) {
      expect(revokedNotice({ serverName: "jira", nothingStored }).toLowerCase()).not.toContain("withh")
    }
  })
})

describe("the shared revocation contract", () => {
  it("names every refusal the engine can emit", async () => {
    const contractPath = new URL(
      "../../../../packages/sdk/contract/mcp-revocation-codes.contract.json",
      import.meta.url,
    )
    const contract = (await Bun.file(contractPath).json()) as { codes: Array<{ code: string }> }
    const published = contract.codes.map((entry) => entry.code).sort()

    expect(published.length).toBeGreaterThan(0)
    expect([...REVOCATION_ENGINE_CODES].sort()).toEqual(published)

    for (const code of published) {
      const message = revocationRefusalMessage(code)
      expect(message, `no extension wording for ${code}`).toBeString()
      expect(message).not.toBe("")
    }
  })
})
