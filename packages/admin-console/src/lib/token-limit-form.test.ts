import { describe, expect, it } from "bun:test"
import {
  buildTokenLimitPayload,
  emptyTokenLimitForm,
  isoToUtcInput,
  microCentsToUsdInput,
  readApiError,
  tokenLimitFormFromRecord,
  tokenLimitStatus,
  tokenLimitTargetLabel,
  tokenLimitTypeLabel,
  utcInputToIso,
  type TokenLimitFormValues,
} from "./token-limit-form"

const ROLE = "c0000000-0000-4000-8000-000000000003"

function form(overrides: Partial<TokenLimitFormValues> = {}): TokenLimitFormValues {
  return {
    ...emptyTokenLimitForm(new Date("2026-10-06T09:30:00.000Z")),
    name: "Monthly",
    maxTokens: "1000",
    ...overrides,
  }
}

describe("token limit form", () => {
  it("treats date inputs as UTC in both directions", () => {
    expect(utcInputToIso("2026-10-06T09:30")).toBe("2026-10-06T09:30:00.000Z")
    expect(isoToUtcInput("2026-10-06T09:30:00.000Z")).toBe("2026-10-06T09:30")
    expect(emptyTokenLimitForm(new Date("2026-10-06T23:45:12.000Z")).startsAt).toBe("2026-10-06T23:45")
  })

  it("converts the USD input to micro-cents", () => {
    const result = buildTokenLimitPayload(form({ limitType: "cost", maxTokens: "", maxCostUsd: "12.5" }))
    expect(result).toMatchObject({ ok: true, payload: { maxCostMicroCents: 1_250_000_000, maxTokens: null } })
  })

  it("round-trips stored micro-cents back to USD for editing", () => {
    expect(microCentsToUsdInput(1_250_000_000)).toBe("12.5")
    expect(microCentsToUsdInput(100_000_000)).toBe("1")
    expect(microCentsToUsdInput(1)).toBe("0.00000001")
  })

  it("sends null to clear the end date", () => {
    const result = buildTokenLimitPayload(form({ endsAt: "" }))
    expect(result).toMatchObject({ ok: true, payload: { endsAt: null } })
  })

  it("nulls the fields that do not apply after a type or target switch", () => {
    const result = buildTokenLimitPayload(
      form({ target: "role", roleId: ROLE, departmentId: "stale", limitType: "tokens", maxCostUsd: "5" }),
    )
    expect(result).toMatchObject({ ok: true, payload: { roleId: ROLE, departmentId: null, maxCostMicroCents: null } })
  })

  it("validates cross-field rules before sending", () => {
    expect(buildTokenLimitPayload(form({ target: "role" }))).toEqual({ ok: false, error: "Choose a role." })
    expect(buildTokenLimitPayload(form({ limitType: "both" }))).toEqual({
      ok: false,
      error: "Enter a maximum cost in USD.",
    })
    expect(buildTokenLimitPayload(form({ endsAt: "2026-10-06T09:00" }))).toEqual({
      ok: false,
      error: "The end date must be after the start date.",
    })
    expect(buildTokenLimitPayload(form({ maxTokens: "1.5" })).ok).toBe(false)
  })

  it("loads a stored record into the form", () => {
    expect(
      tokenLimitFormFromRecord({
        name: "Team",
        target: "department",
        departmentId: "d1",
        period: "daily",
        limitType: "both",
        maxTokens: 5,
        maxCostMicroCents: 300_000_000,
        startsAt: "2026-10-01T00:00:00.000Z",
        endsAt: null,
        enabled: false,
      }),
    ).toMatchObject({ target: "department", maxCostUsd: "3", startsAt: "2026-10-01T00:00", endsAt: "" })
  })

  it("reads API error messages for toasts", async () => {
    expect(
      await readApiError(
        new Response(JSON.stringify({ error: { code: "not_found", message: "Role not found", status: 404 } })),
        "Failed",
      ),
    ).toBe("Role not found")
    expect(await readApiError(new Response(JSON.stringify({ error: "Role not found" })), "Failed")).toBe("Failed")
    expect(await readApiError(new Response("not json"), "Failed")).toBe("Failed")
  })

  it("labels scheduled and ended limits", () => {
    const now = new Date("2026-10-06T00:00:00.000Z")
    expect(tokenLimitStatus({ enabled: true, startsAt: "2026-11-01T00:00:00.000Z" }, now)).toBe("Scheduled")
    expect(
      tokenLimitStatus(
        { enabled: true, startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-02-01T00:00:00.000Z" },
        now,
      ),
    ).toBe("Ended")
    expect(tokenLimitStatus({ enabled: false, startsAt: "2026-01-01T00:00:00.000Z" }, now)).toBe("Disabled")
    expect(tokenLimitStatus({ enabled: true, startsAt: "2026-01-01T00:00:00.000Z" }, now)).toBe("Active")
  })

  it("describes who a limit applies to and what it caps", () => {
    const names = { roles: new Map([[ROLE, "Engineers"]]), departments: new Map([["d1", "Platform"]]) }
    expect(tokenLimitTargetLabel({ target: "global" }, names)).toBe("Global")
    expect(tokenLimitTargetLabel({ target: "role", roleId: ROLE }, names)).toBe("Role: Engineers")
    expect(tokenLimitTargetLabel({ target: "department", departmentId: "d9" }, names)).toBe("Department: d9")
    expect(tokenLimitTypeLabel("tokens")).toBe("Tokens")
    expect(tokenLimitTypeLabel("cost")).toBe("Cost")
    expect(tokenLimitTypeLabel("both")).toBe("Tokens and cost")
  })
})
