import { describe, expect, it } from "bun:test"
import { ReservedGroups } from "./reserved-groups"

describe("ReservedGroups", () => {
  it("treats the owner group and its case, width, whitespace and invisible variants as reserved", () => {
    const variants = [
      "local_admin_group",
      "LOCAL_ADMIN_GROUP",
      "Local_Admin_Group",
      " local_admin_group ",
      "\tlocal_admin_group\n",
      "local_admin_group​",
      "‍local_admin_group",
      "ｌocal_admin_group",
      "local_admin_­group",
    ]
    expect(variants.filter((group) => !ReservedGroups.isReserved(group))).toEqual([])
  })

  it("keeps ordinary groups", () => {
    expect(ReservedGroups.isReserved("local_admin_groups")).toBe(false)
    expect(ReservedGroups.isReserved("admins")).toBe(false)
    expect(ReservedGroups.isReserved("3f2a9c1e-7b4d-4e0a-9c61-2d8f5b7e1a90")).toBe(false)
  })

  it("strips reserved names and non-strings from an external group list", () => {
    expect(
      ReservedGroups.withoutReserved(["engineering", "local_admin_group", 7, " LOCAL_ADMIN_GROUP", "ops"]),
    ).toEqual(["engineering", "ops"])
    expect(ReservedGroups.withoutReserved(null)).toEqual([])
    expect(ReservedGroups.withoutReserved(undefined)).toEqual([])
  })

  it("adds the owner group only from the owner flag", () => {
    expect(ReservedGroups.forSubject({ isOwner: true, externalGroups: ["ops"] })).toEqual(["local_admin_group", "ops"])
    expect(ReservedGroups.forSubject({ isOwner: false, externalGroups: ["local_admin_group", "ops"] })).toEqual(["ops"])
    expect(ReservedGroups.forSubject({ isOwner: undefined, externalGroups: ["local_admin_group"] })).toEqual([])
    expect(ReservedGroups.forSubject({ isOwner: null, externalGroups: null })).toEqual([])
  })

  it("never duplicates the owner group when an owner's snapshot carries it", () => {
    expect(ReservedGroups.forSubject({ isOwner: true, externalGroups: ["local_admin_group"] })).toEqual([
      "local_admin_group",
    ])
  })
})
