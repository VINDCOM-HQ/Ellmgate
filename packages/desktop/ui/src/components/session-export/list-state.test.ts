import { describe, expect, test } from "bun:test"
import { canRevokeExport, markRevoked, ownerLabel, sortExports } from "./list-state"
import { SUMMARY } from "./test-fixtures"

describe("export list actions", () => {
  test("revoke needs the permission and a live share", () => {
    expect(canRevokeExport(SUMMARY)).toBe(false)
    const owned = { ...SUMMARY, permissions: { ...SUMMARY.permissions, revoke: true } }
    expect(canRevokeExport(owned)).toBe(true)
    expect(canRevokeExport({ ...owned, status: "revoked" })).toBe(false)
  })

  test("labels the owner by name then email", () => {
    expect(ownerLabel(SUMMARY)).toBe("Alex Citizen")
    expect(ownerLabel({ ...SUMMARY, owner: { id: "u", displayName: "", email: "e@x.test" } })).toBe("e@x.test")
    expect(ownerLabel({ ...SUMMARY, owner: null })).toBeUndefined()
  })

  test("sorts live shares first, newest first", () => {
    const older = { ...SUMMARY, id: "a", createdAt: "2026-09-01T00:00:00.000Z" }
    const newer = { ...SUMMARY, id: "b", createdAt: "2026-10-05T00:00:00.000Z" }
    const revoked = { ...SUMMARY, id: "c", status: "revoked" as const, createdAt: "2026-10-07T00:00:00.000Z" }
    expect(sortExports([revoked, older, newer]).map((entry) => entry.id)).toEqual(["b", "a", "c"])
  })

  test("marks a share revoked without mutating the list", () => {
    const list = [SUMMARY]
    const next = markRevoked(list, SUMMARY.id, "2026-10-08T00:00:00.000Z")
    expect(next[0]?.status).toBe("revoked")
    expect(list[0]?.status).toBe("live")
  })
})
