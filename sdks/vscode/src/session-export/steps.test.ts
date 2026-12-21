import { describe, it, expect } from "bun:test"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { ClientFailure } from "./client"
import type { EngineExport } from "./engine-export"
import {
  CLOSED_GATE,
  DISABLED_MESSAGE,
  UNAVAILABLE_MESSAGE,
  audienceDescription,
  audienceItems,
  buildAudience,
  chooseAudienceScope,
  checkShareGate,
  confirmDetail,
  errorMessage,
  exportDoneMessage,
  gateFromPolicy,
  mergeAudience,
  needsAudience,
  parseTtl,
  previewDetail,
  purposeItems,
  redactionSummary,
  resolveSessionId,
  validateTtl,
} from "./steps"

const POLICY = SessionExport.DEFAULT_POLICY
const USER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const ROLE_ID = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const DEPT_ID = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee"

function failure(code: string, status = 400, message = "raw"): ClientFailure {
  return { ok: false, status, code, message }
}

describe("gating", () => {
  it("opens when the policy is enabled and the console is available", () => {
    const gate = gateFromPolicy({ ok: true, data: { policy: POLICY, available: true } })
    expect(gate.enabled).toBe(true)
    expect(checkShareGate(gate).refused).toBe(false)
  })

  it("stays closed when the policy is disabled", () => {
    const gate = gateFromPolicy({ ok: true, data: { policy: { ...POLICY, enabled: false }, available: true } })
    expect(gate.enabled).toBe(false)
    expect(checkShareGate(gate)).toEqual({ refused: true, message: DISABLED_MESSAGE })
  })

  it("stays closed when the engine fails", () => {
    expect(gateFromPolicy(failure("engine_unreachable"))).toEqual(CLOSED_GATE)
    expect(checkShareGate(CLOSED_GATE)).toEqual({ refused: true, message: DISABLED_MESSAGE })
  })

  it("asks the user to sign in when the console is unavailable", () => {
    const gate = gateFromPolicy({ ok: true, data: { policy: POLICY, available: false } })
    expect(checkShareGate(gate)).toEqual({ refused: true, message: UNAVAILABLE_MESSAGE })
  })
})

describe("error messages", () => {
  it("maps known codes", () => {
    expect(errorMessage(failure("session_exports_disabled", 403))).toBe(DISABLED_MESSAGE)
    expect(errorMessage(failure("preview_expired", 410))).toContain("expired")
  })

  it("explains a secret policy block", () => {
    expect(errorMessage(failure("secret_blocked", 422))).toContain("secret policy")
  })

  it("falls back to the engine message", () => {
    expect(errorMessage(failure("idempotency_key_reused", 409, "Conflict"))).toBe("Conflict")
  })
})

describe("session resolution", () => {
  it("prefers an explicit argument", () => {
    expect(resolveSessionId(" ses_arg ", "ses_active")).toBe("ses_arg")
  })

  it("falls back to the active session", () => {
    expect(resolveSessionId(undefined, "ses_active")).toBe("ses_active")
    expect(resolveSessionId({ id: "x" }, undefined)).toBeUndefined()
  })
})

describe("preview summary", () => {
  const preview: EngineExport.Preview = {
    previewId: "p",
    expiresAt: "1970-01-01T00:00:00.000Z",
    title: "Fix login",
    bytes: 2048,
    stats: { messages: 4, parts: 9, toolCalls: 2, diffs: 1, durationMs: 0 },
    redaction: { scanner: "s", version: "1", counts: { github_token: 1, aws_key: 2 }, total: 3 },
    includesReasoning: false,
    toolOutput: "truncated",
    truncatedToolOutputs: 1,
    omittedAttachments: 2,
  }

  it("lists stats, redactions and omissions", () => {
    const detail = previewDetail(preview)
    expect(detail).toContain("4 messages, 2 tool calls, 1 diffs, 2.0 KB.")
    expect(detail).toContain("3 items were redacted (aws_key: 2, github_token: 1).")
    expect(detail).toContain("1 outputs shortened")
    expect(detail).toContain("2 attachments are left out.")
  })

  it("reports no redactions", () => {
    expect(redactionSummary({}, 0)).toBe("No secrets were found.")
  })
})

describe("purpose and expiry", () => {
  it("offers only the allowed purposes", () => {
    expect(purposeItems(POLICY).map((item) => item.purpose)).toEqual(["colleague", "support"])
  })

  it("skips the audience for support", () => {
    expect(needsAudience("support")).toBe(false)
    expect(needsAudience("colleague")).toBe(true)
    expect(needsAudience("archive")).toBe(true)
  })

  it("validates expiry against maxTtlDays", () => {
    const policy = { ...POLICY, maxTtlDays: 30 }
    expect(validateTtl("7", policy)).toBeUndefined()
    expect(validateTtl("0", policy)).toContain("at least 1")
    expect(validateTtl("31", policy)).toContain("30")
    expect(validateTtl("1.5", policy)).toContain("whole number")
    expect(validateTtl("-3", policy)).toContain("whole number")
    expect(parseTtl(" 14 ", policy)).toBe(14)
    expect(parseTtl("abc", policy)).toBeUndefined()
  })
})

describe("audience", () => {
  const candidates: EngineExport.AudienceCandidates = {
    users: [{ id: USER_ID, displayName: "Sam", email: "sam@example.test" }],
    roles: [{ id: ROLE_ID, name: "Engineers" }],
    departments: [{ id: DEPT_ID, name: "Platform", code: "PLT" }],
    supportRoles: [],
    audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
  }

  it("maps candidates to items", () => {
    const items = audienceItems(candidates)
    expect(items.map((item) => item.key)).toEqual([`user:${USER_ID}`, `role:${ROLE_ID}`, `department:${DEPT_ID}`])
    expect(items[0]?.description).toBe("User, sam@example.test")
  })

  it("hides kinds the policy does not allow", () => {
    const items = audienceItems({ ...candidates, audience: { ...candidates.audience, roles: false } })
    expect(items.some((item) => item.kind === "role")).toBe(false)
  })

  it("keeps earlier selections when new results arrive", () => {
    const [user, role] = audienceItems(candidates)
    if (!user || !role) throw new Error("fixture")
    const merged = mergeAudience([user], [role, user])
    expect(merged.map((item) => item.key)).toEqual([user.key, role.key])
  })

  it("sends an expanded department audience only after explicit consent and current permission", async () => {
    const items = audienceItems(candidates)
    const disallowed = await chooseAudienceScope(items, false, async () => {
      throw new Error("unexpected scope prompt")
    })
    expect(disallowed?.departments).toEqual([{ id: DEPT_ID, includeSubDepartments: false }])
    expect(await chooseAudienceScope(items, true, async () => undefined)).toBeUndefined()
    for (const choice of [false, true]) {
      const audience = await chooseAudienceScope(items, true, async () => choice)
      expect(audience?.departments).toEqual([{ id: DEPT_ID, includeSubDepartments: choice }])
    }
  })

  it("builds the export audience without duplicates", () => {
    const items = audienceItems(candidates)
    const audience = buildAudience([...items, ...items], true)
    expect(audience).toEqual({
      users: [USER_ID],
      roles: [ROLE_ID],
      departments: [{ id: DEPT_ID, includeSubDepartments: true }],
      access: "view",
    })
    expect(audienceDescription(audience, "colleague")).toBe("1 user, 1 role, 1 department (including sub-departments)")
    expect(audienceDescription(buildAudience(items, false), "colleague")).toBe("1 user, 1 role, 1 department")
    expect(audienceDescription(audience, "support")).toBe("your support team")
  })
})

describe("confirmation and result", () => {
  it("describes a support share without access", () => {
    const detail = confirmDetail({
      title: "t",
      purpose: "support",
      audience: { users: [], roles: [], departments: [], access: "view" },
      ttlDays: 1,
    })
    expect(detail).toContain("Shared with: your support team")
    expect(detail).not.toContain("Access:")
    expect(detail).toContain("Expires in: 1 day")
  })

  it("shows the id and expiry date", () => {
    const message = exportDoneMessage({
      id: "abc",
      expiresAt: "2026-10-31T12:00:00.000Z",
      contentSha256: "x",
      redactionCounts: {},
      injectionSuspected: true,
      replayed: false,
    })
    expect(message).toContain("Export id abc, expires 2026-10-31.")
    expect(message).toContain("prompt injection")
  })
})
