import { describe, expect, it } from "bun:test"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import {
  defaultForm,
  devicesSummary,
  everyDeviceWarning,
  formFromEntry,
  formProblems,
  hostnamesOf,
  isExpired,
  modeBadge,
  modeLabel,
  payloadOf,
  peopleSummary,
  toggled,
  type Targets,
} from "./elevated-execution-view"

const NOW = new Date("2026-12-09T00:00:00.000Z")
const USER = "b1000000-0000-4000-8000-000000000001"
const ROLE = "c1000000-0000-4000-8000-000000000001"
const DEVICE = "d1000000-0000-4000-8000-000000000001"
const GROUP = "e1000000-0000-4000-8000-000000000001"

const TARGETS: Targets = {
  users: [{ id: USER, displayName: "Avery Admin", email: "avery@corp.example" }],
  roles: [{ id: ROLE, name: "Server operators" }],
  devices: [
    {
      id: DEVICE,
      hostname: "build-01",
      platform: "linux",
      makProtection: "tpm",
      tokenId: GROUP,
      scope: "machine",
      lastHeartbeatAt: null,
    },
  ],
  groups: [{ id: GROUP, label: "Build servers", tokenClass: "bulk" }],
}

describe("elevated execution view", () => {
  it("labels the modes as the console names them", () => {
    expect(modeLabel("approve")).toBe("Allow with approval")
    expect(modeBadge("refuse")).toBe("red")
    expect(modeBadge("approve")).toBe("amber")
    expect(modeBadge("allow")).toBe("green")
  })

  it("builds a payload the API schema accepts", () => {
    const form = {
      ...defaultForm(),
      userIds: [USER],
      activationIds: [DEVICE],
      hostnamesText: "build-01\nbuild-01, build-02",
      note: "  CI runner  ",
    }
    const payload = payloadOf(form)
    expect(ElevatedExecution.EntryInput.safeParse(payload).success).toBe(true)
    expect(payload.note).toBe("CI runner")
    expect(payload.devices).toEqual({
      kind: "selected",
      activationIds: [DEVICE],
      tokenIds: [],
      hostnames: ["build-01", "build-02"],
    })
  })

  it("round-trips an entry through the form", () => {
    const entry: ElevatedExecution.Entry = {
      id: "f1000000-0000-4000-8000-000000000001",
      mode: "approve",
      people: { kind: "selected", userIds: [USER], roleIds: [ROLE] },
      devices: { kind: "selected", activationIds: [DEVICE], tokenIds: [GROUP], hostnames: ["build-01"] },
      requireHardwareKey: true,
      expiresAt: "2027-01-01T00:00:00.000Z",
      note: "Release servers",
      enabled: false,
    }
    const { id: _id, ...input } = entry
    expect(payloadOf(formFromEntry(entry))).toEqual(input)
  })

  it("reports an empty selection, a bad hostname, a past expiry and a long note", () => {
    expect(formProblems(defaultForm(), NOW)).toHaveLength(2)
    const bad = {
      ...defaultForm(),
      peopleKind: "anyone" as const,
      devicesKind: "selected" as const,
      hostnamesText: "bad host!",
      expiresOn: "2026-01-01T00:00",
      note: "x".repeat(501),
    }
    expect(formProblems(bad, NOW)).toEqual([
      '"bad host!" is not a valid hostname.',
      "The expiry must be in the future.",
      "The note is longer than 500 characters.",
    ])
  })

  it("warns when a granting entry applies on every device", () => {
    expect(everyDeviceWarning({ ...defaultForm(), devicesKind: "any" })).toBe(true)
    expect(everyDeviceWarning({ ...defaultForm(), devicesKind: "any", mode: "refuse" })).toBe(false)
    expect(everyDeviceWarning(defaultForm())).toBe(false)
  })

  it("summarises people and devices by name", () => {
    expect(peopleSummary({ kind: "selected", userIds: [USER], roleIds: [ROLE] }, TARGETS)).toEqual([
      "Avery Admin",
      "Role: Server operators",
    ])
    expect(
      devicesSummary({ kind: "selected", activationIds: [DEVICE], tokenIds: [GROUP], hostnames: ["h1"] }, TARGETS),
    ).toEqual(["build-01", "Group: Build servers", "Hostname: h1"])
    expect(devicesSummary({ kind: "any" }, TARGETS)).toEqual(["Any enrolled device"])
  })

  it("toggles ids without mutating and detects expiry", () => {
    const ids = [USER]
    expect(toggled(ids, USER)).toEqual([])
    expect(toggled(ids, ROLE)).toEqual([USER, ROLE])
    expect(ids).toEqual([USER])
    expect(hostnamesOf(" a \n\n b ")).toEqual(["a", "b"])
    expect(isExpired("2026-12-08T00:00:00.000Z", NOW)).toBe(true)
    expect(isExpired(null, NOW)).toBe(false)
  })
})
