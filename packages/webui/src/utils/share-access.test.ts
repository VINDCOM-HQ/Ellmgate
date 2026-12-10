import { describe, expect, it } from "bun:test"
import type { ShareAudienceEntry } from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  accessErrorMessage,
  canAddPeople,
  canRemove,
  entryDetail,
  entryLabel,
  hasAccess,
  updateRequestFor,
  withEntry,
  withoutEntry,
} from "./share-access"

const BEA = "0f1e2d3c-4b5a-4968-8776-655443322110"
const ENG = "1f1e2d3c-4b5a-4968-8776-655443322110"
const PLATFORM = "2f1e2d3c-4b5a-4968-8776-655443322110"

const bea: ShareAudienceEntry = { kind: "user", id: BEA, name: "Bea", email: "bea@example.test" }
const eng: ShareAudienceEntry = { kind: "role", id: ENG, name: "Engineering", email: null }
const platform: ShareAudienceEntry = {
  kind: "department",
  id: PLATFORM,
  name: "Platform",
  email: null,
  includeSubDepartments: true,
}

describe("share access helpers", () => {
  it("labels people by name with their email beside it, and falls back when a name is gone", () => {
    expect(entryLabel(bea)).toBe("Bea")
    expect(entryDetail(bea)).toBe("bea@example.test")
    expect(entryLabel({ ...bea, name: null })).toBe("bea@example.test")
    expect(entryDetail({ ...bea, name: null })).toBe("Person")
    expect(entryLabel({ ...eng, name: null })).toBe("Removed role")
    expect(entryDetail(eng)).toBe("Role")
    expect(entryDetail(platform)).toBe("Department and its sub-departments")
  })

  it("never lets the last entry be removed, so the owner stops sharing instead", () => {
    expect(canRemove([bea])).toBe(false)
    expect(canRemove([bea, eng])).toBe(true)
    expect(canRemove([])).toBe(false)
  })

  it("adds a picked entry once and removes exactly one entry", () => {
    const added = withEntry([bea], { kind: "roles", id: ENG, label: "Engineering", includeSubDepartments: false })
    expect(added.map((entry) => entry.id)).toEqual([BEA, ENG])
    expect(withEntry(added, { kind: "users", id: BEA, label: "Bea", includeSubDepartments: false })).toHaveLength(2)
    expect(hasAccess(added, "roles", ENG)).toBe(true)
    expect(hasAccess(added, "departments", ENG)).toBe(false)
    expect(withoutEntry(added, eng)).toEqual([bea])
  })

  it("builds the whole audience as the update body", () => {
    expect(updateRequestFor([bea, eng, platform])).toEqual({
      grants: {
        users: [BEA],
        roles: [ENG],
        departments: [{ id: PLATFORM, includeSubDepartments: true }],
      },
    })
  })

  it("only offers adding people to a colleague share that is not on hold", () => {
    expect(canAddPeople({ purpose: "colleague" })).toBe(true)
    expect(canAddPeople({ purpose: "support" })).toBe(false)
    expect(canAddPeople({ purpose: "colleague", legalHold: true })).toBe(false)
  })

  it("explains each refusal without server text", () => {
    expect(accessErrorMessage(404)).toBe("This chat is no longer shared.")
    expect(accessErrorMessage(409)).toContain("legal hold")
    expect(accessErrorMessage(503)).toContain("nothing changed")
    expect(accessErrorMessage(null)).toBe("Something went wrong. Try again.")
  })
})
