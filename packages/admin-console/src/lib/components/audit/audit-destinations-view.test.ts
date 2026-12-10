import { describe, expect, it } from "bun:test"
import {
  USE_DEFAULT,
  canManageDestinations,
  choiceLabel,
  destinationLabel,
  formChanged,
  formFrom,
  groupRows,
  parseChoice,
  parseDestination,
  policyFrom,
  readAuditDestinations,
  withDefault,
  withGroupChoice,
  type AuditDestinations,
} from "./audit-destinations-view"

const GROUP_A = "d1000000-0000-4000-8000-0000000000a1"
const GROUP_B = "d1000000-0000-4000-8000-0000000000b1"
const GONE = "d1000000-0000-4000-8000-0000000000c1"

const VIEW: AuditDestinations = {
  default: "both",
  overrides: [
    { groupId: GROUP_B, label: "Finance", destination: "os_log" },
    { groupId: GONE, label: "Old laptops", destination: "console" },
  ],
  groups: [
    { groupId: GROUP_A, label: "Engineering", tokenClass: "link", revoked: false },
    { groupId: GROUP_B, label: "Finance", tokenClass: "bulk", revoked: true },
  ],
}

describe("readAuditDestinations", () => {
  it("reads the reply and refuses an unknown destination", () => {
    expect(readAuditDestinations({ data: VIEW })).toEqual(VIEW)
    expect(readAuditDestinations({ data: { ...VIEW, default: "syslog" } })).toBeNull()
  })
})

describe("audit destination labels and permission", () => {
  it("names every destination and the default choice", () => {
    expect(destinationLabel("both")).toBe("Admin console and OS log")
    expect(destinationLabel("os_log")).toBe("OS log only")
    expect(destinationLabel("console")).toBe("Admin console only")
    expect(choiceLabel(USE_DEFAULT, "os_log")).toBe("Default (OS log only)")
    expect(choiceLabel("console", "both")).toBe("Admin console only")
  })

  it("lets only manage_security edit", () => {
    expect(canManageDestinations({ manage_security: true })).toBe(true)
    expect(canManageDestinations({ view_audit_trail: true })).toBe(false)
    expect(canManageDestinations(undefined)).toBe(false)
  })

  it("parses select values strictly", () => {
    expect(parseChoice("os_log")).toBe("os_log")
    expect(parseChoice("anything")).toBe(USE_DEFAULT)
    expect(parseDestination("console", "both")).toBe("console")
    expect(parseDestination("bad", "both")).toBe("both")
  })
})

describe("audit destination form", () => {
  it("lists every group with its override, and keeps an override whose group is no longer listed", () => {
    expect(groupRows(VIEW)).toEqual([
      { groupId: GROUP_A, label: "Engineering", revoked: false, choice: USE_DEFAULT },
      { groupId: GROUP_B, label: "Finance", revoked: true, choice: "os_log" },
      { groupId: GONE, label: "Old laptops", revoked: false, choice: "console" },
    ])
  })

  it("builds the policy from the form, leaving out groups on the default", () => {
    const form = withGroupChoice(withDefault(formFrom(VIEW), "console"), GROUP_A, "both")
    expect(policyFrom(form)).toEqual({
      default: "console",
      overrides: [
        { groupId: GROUP_A, destination: "both" },
        { groupId: GROUP_B, destination: "os_log" },
        { groupId: GONE, destination: "console" },
      ],
    })
    expect(policyFrom(withGroupChoice(formFrom(VIEW), GROUP_B, USE_DEFAULT)).overrides).toEqual([
      { groupId: GONE, destination: "console" },
    ])
  })

  it("knows when the form differs from what is stored", () => {
    const form = formFrom(VIEW)
    expect(formChanged(form, VIEW)).toBe(false)
    expect(formChanged(withDefault(form, "os_log"), VIEW)).toBe(true)
    expect(formChanged(withGroupChoice(form, GROUP_A, USE_DEFAULT), VIEW)).toBe(false)
  })
})
