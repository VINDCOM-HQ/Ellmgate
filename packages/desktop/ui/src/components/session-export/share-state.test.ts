import { describe, expect, test } from "bun:test"
import {
  availablePurposes,
  buildExportRequest,
  canRequestPreview,
  clampTtlDays,
  failureMessageKey,
  formatBytes,
  initialDraft,
  previewExpired,
  redactionRows,
  setDepartmentSubtree,
  setPurpose,
  setTtlDays,
  toggleDepartment,
  toggleRole,
  toggleUser,
  visibleCandidates,
} from "./share-state"
import { POLICY, PREVIEW } from "./test-fixtures"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"

const USER = { id: "u2", displayName: "Sam", email: "sam@example.test" }
const ROLE = { id: "r1", name: "Engineers" }
const DEPARTMENT = { id: "d1", name: "Platform", code: "PLT" }

describe("purposes and defaults", () => {
  test("offers only allowed purposes in a stable order", () => {
    expect(availablePurposes({ ...POLICY, allowedPurposes: ["archive", "colleague"] })).toEqual([
      "colleague",
      "archive",
    ])
  })

  test("defaults to colleague and the policy default expiry", () => {
    const draft = initialDraft(POLICY)
    expect(draft).toEqual({ purpose: "colleague", ttlDays: 30, users: [], roles: [], departments: [] })
  })

  test("falls back to the first allowed purpose when colleague is not allowed", () => {
    expect(initialDraft({ ...POLICY, allowedPurposes: ["support"] }).purpose).toBe("support")
  })

  test("refuses a purpose the policy does not allow", () => {
    const draft = initialDraft(POLICY)
    expect(setPurpose(draft, "archive", POLICY)).toBe(draft)
    expect(setPurpose(draft, "support", POLICY).purpose).toBe("support")
  })
})

describe("expiry", () => {
  test("clamps to between one day and the policy maximum", () => {
    expect(clampTtlDays(0, POLICY)).toBe(1)
    expect(clampTtlDays(500, POLICY)).toBe(90)
    expect(clampTtlDays(7.8, POLICY)).toBe(7)
    expect(clampTtlDays(Number.NaN, POLICY)).toBe(30)
    expect(setTtlDays(initialDraft(POLICY), 120, POLICY).ttlDays).toBe(90)
  })
})

describe("audience selection", () => {
  test("toggles entries immutably", () => {
    const draft = initialDraft(POLICY)
    const withUser = toggleUser(draft, USER)
    expect(draft.users).toEqual([])
    expect(withUser.users).toEqual([USER])
    expect(toggleUser(withUser, USER).users).toEqual([])
    expect(toggleRole(draft, ROLE).roles).toEqual([ROLE])
    const withDepartment = toggleDepartment(draft, DEPARTMENT)
    expect(withDepartment.departments).toEqual([{ ...DEPARTMENT, includeSubDepartments: false }])
    expect(setDepartmentSubtree(withDepartment, "d1", true).departments[0]?.includeSubDepartments).toBe(true)
    expect(withDepartment.departments[0]?.includeSubDepartments).toBe(false)
  })

  test("colleague shares need an audience but support and archive do not", () => {
    const mutablePolicy: SessionExport.Policy = { ...POLICY, allowedPurposes: ["colleague", "support", "archive"] }
    const draft = initialDraft(mutablePolicy)
    expect(canRequestPreview(draft, mutablePolicy)).toBe(false)
    expect(canRequestPreview(toggleUser(draft, USER), mutablePolicy)).toBe(true)
    expect(canRequestPreview({ ...draft, purpose: "support" }, mutablePolicy)).toBe(true)
    expect(canRequestPreview({ ...draft, purpose: "archive" }, mutablePolicy)).toBe(true)
    expect(canRequestPreview(toggleUser(draft, USER), { ...mutablePolicy, enabled: false })).toBe(false)
  })

  test("hides candidate kinds the policy or engine disables", () => {
    const candidates = {
      users: [USER],
      roles: [ROLE],
      departments: [DEPARTMENT],
      supportRoles: [],
      audience: { users: true, roles: false, departments: true, includeSubDepartments: true },
    }
    const visible = visibleCandidates(candidates, { ...POLICY, audience: { ...POLICY.audience, departments: false } })
    expect(visible).toEqual({ users: [USER], roles: [], departments: [] })
    expect(visibleCandidates(undefined, POLICY)).toEqual({ users: [], roles: [], departments: [] })
  })
})

describe("buildExportRequest", () => {
  test("sends ids, subtree flags and view access for colleague shares", () => {
    const draft = setDepartmentSubtree(
      toggleDepartment(toggleRole(toggleUser(initialDraft(POLICY), USER), ROLE), DEPARTMENT),
      "d1",
      true,
    )
    expect(buildExportRequest("prev_1", { ...draft, ttlDays: 14 }, POLICY)).toEqual({
      previewId: "prev_1",
      purpose: "colleague",
      ttlDays: 14,
      audience: {
        users: ["u2"],
        roles: ["r1"],
        departments: [{ id: "d1", includeSubDepartments: true }],
        access: "view",
      },
    })
  })

  test("sends an empty audience for support shares", () => {
    const draft = {
      ...toggleUser(initialDraft(POLICY), USER),
      purpose: "support" as const,
    }
    expect(buildExportRequest("prev_1", draft, POLICY).audience).toEqual({
      users: [],
      roles: [],
      departments: [],
      access: "view",
    })
  })

  test("drops subtree flags and audience kinds the policy forbids", () => {
    const policy = {
      ...POLICY,
      audience: { ...POLICY.audience, includeSubDepartments: false, roles: false },
    }
    const draft = setDepartmentSubtree(toggleDepartment(toggleRole(initialDraft(POLICY), ROLE), DEPARTMENT), "d1", true)
    expect(buildExportRequest("p", draft, policy).audience).toEqual({
      users: [],
      roles: [],
      departments: [{ id: "d1", includeSubDepartments: false }],
      access: "view",
    })
  })
})

describe("preview helpers", () => {
  test("lists non-zero redaction kinds by count", () => {
    expect(redactionRows(PREVIEW)).toEqual([
      { kind: "github_token", count: 3 },
      { kind: "aws_key", count: 2 },
    ])
  })

  test("detects an expired preview", () => {
    expect(previewExpired(PREVIEW, 999_999)).toBe(false)
    expect(previewExpired(PREVIEW, 1_000_000)).toBe(true)
  })

  test("formats byte sizes", () => {
    expect(formatBytes(0)).toBe("0 B")
    expect(formatBytes(512)).toBe("512 B")
    expect(formatBytes(2048)).toBe("2.0 KB")
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB")
  })
})

describe("failureMessageKey", () => {
  test("maps contract codes and the secret-policy block", () => {
    expect(failureMessageKey({ code: "preview_expired", status: 410 })).toBe("sharing.error.previewExpired")
    expect(failureMessageKey({ code: "network_error", status: 0 })).toBe("sharing.error.unavailable")
    expect(failureMessageKey({ code: "secret_blocked", status: 422 })).toBe("sharing.error.blocked")
    expect(failureMessageKey({ code: "function toString() { [native code] }", status: 500 })).toBe(
      "sharing.error.generic",
    )
  })
})
