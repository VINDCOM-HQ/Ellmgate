import { describe, expect, it } from "bun:test"
import { ElevatedExecution } from "./elevated-execution"
import { PolicyRefusalClasses } from "./policy-refusal-classes"

const NOW = new Date("2026-12-09T10:00:00.000Z")
const USER = "0b8f3f9e-61a4-4d0c-9a39-6f3a1c2b7d01"
const OTHER_USER = "0b8f3f9e-61a4-4d0c-9a39-6f3a1c2b7d02"
const ROLE = "5c2d6f4a-8b1e-4f7a-9c3d-2e1f0a9b8c01"
const ACTIVATION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01"
const OTHER_ACTIVATION = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02"
const ENROLMENT_LINK_ID = "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b01"
const OTHER_ENROLMENT_LINK_ID = "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b02"
const THUMBPRINT = "A".repeat(43)

type Entry = ElevatedExecution.Entry

function entry(overrides: Partial<Entry> & Pick<Entry, "id">): Entry {
  return {
    mode: "allow",
    people: { kind: "selected", userIds: [USER], roleIds: [] },
    devices: { kind: "selected", activationIds: [ACTIVATION], tokenIds: [], hostnames: [] },
    requireHardwareKey: false,
    expiresAt: null,
    note: "",
    enabled: true,
    ...overrides,
  }
}

function device(overrides: Partial<ElevatedExecution.CallerDevice> = {}): ElevatedExecution.CallerDevice {
  return {
    activationId: ACTIVATION,
    tokenId: ENROLMENT_LINK_ID,
    active: true,
    hostname: "build-01",
    hostnameUnique: true,
    reportedHostname: "build-01",
    makProtection: "software",
    cloneSuspected: false,
    ...overrides,
  }
}

function caller(overrides: Partial<ElevatedExecution.Caller> = {}): ElevatedExecution.Caller {
  return { userId: USER, roleIds: [], device: device(), ...overrides }
}

describe("ElevatedExecution.resolve", () => {
  it("refuses when no entry matches", () => {
    expect(ElevatedExecution.resolve([], caller(), NOW)).toEqual({ mode: "refuse", decidedBy: null })
  })

  it("allows when the person and the device match the same entry", () => {
    expect(ElevatedExecution.resolve([entry({ id: "a" })], caller(), NOW)).toEqual({ mode: "allow", decidedBy: "a" })
  })

  it("does not allow on a person match alone", () => {
    const only = entry({
      id: "a",
      devices: { kind: "selected", activationIds: [OTHER_ACTIVATION], tokenIds: [], hostnames: [] },
    })
    expect(ElevatedExecution.resolve([only], caller(), NOW).mode).toBe("refuse")
  })

  it("does not allow on a device match alone", () => {
    const only = entry({ id: "a", people: { kind: "selected", userIds: [OTHER_USER], roleIds: [] } })
    expect(ElevatedExecution.resolve([only], caller(), NOW).mode).toBe("refuse")
  })

  it("does not combine a person from one entry with a device from another", () => {
    const people = entry({
      id: "a",
      devices: { kind: "selected", activationIds: [OTHER_ACTIVATION], tokenIds: [], hostnames: [] },
    })
    const devices = entry({ id: "b", people: { kind: "selected", userIds: [OTHER_USER], roleIds: [] } })
    expect(ElevatedExecution.resolve([people, devices], caller(), NOW).mode).toBe("refuse")
  })

  it("lets any refusing entry win", () => {
    const allow = entry({ id: "a" })
    const refuse = entry({ id: "b", mode: "refuse", people: { kind: "anyone" }, devices: { kind: "any" } })
    expect(ElevatedExecution.resolve([allow, refuse], caller(), NOW)).toEqual({ mode: "refuse", decidedBy: "b" })
  })

  it("takes the strictest of approval and allow", () => {
    const allow = entry({ id: "a" })
    const approve = entry({ id: "b", mode: "approve", people: { kind: "selected", userIds: [], roleIds: [ROLE] } })
    expect(ElevatedExecution.resolve([allow, approve], caller({ roleIds: [ROLE] }), NOW)).toEqual({
      mode: "approve",
      decidedBy: "b",
    })
  })

  it("matches people by role and anyone", () => {
    const byRole = entry({ id: "a", people: { kind: "selected", userIds: [], roleIds: [ROLE] } })
    expect(ElevatedExecution.resolve([byRole], caller({ roleIds: [ROLE] }), NOW).mode).toBe("allow")
    expect(ElevatedExecution.resolve([byRole], caller(), NOW).mode).toBe("refuse")
    const anyone = entry({ id: "b", people: { kind: "anyone" } })
    expect(ElevatedExecution.resolve([anyone], caller({ userId: null }), NOW).mode).toBe("allow")
  })

  it("matches a device group on the enrolment token", () => {
    const group = entry({
      id: "a",
      devices: { kind: "selected", activationIds: [], tokenIds: [ENROLMENT_LINK_ID], hostnames: [] },
    })
    expect(ElevatedExecution.resolve([group], caller(), NOW).mode).toBe("allow")
    expect(
      ElevatedExecution.resolve([group], caller({ device: device({ tokenId: OTHER_ENROLMENT_LINK_ID }) }), NOW).mode,
    ).toBe("refuse")
  })

  it("never matches an unenrolled, revoked or clone-suspected device", () => {
    const any = entry({ id: "a", devices: { kind: "any" } })
    expect(ElevatedExecution.resolve([any], caller({ device: null }), NOW).mode).toBe("refuse")
    expect(ElevatedExecution.resolve([any], caller({ device: device({ active: false }) }), NOW).mode).toBe("refuse")
    expect(ElevatedExecution.resolve([any], caller({ device: device({ cloneSuspected: true }) }), NOW).mode).toBe(
      "refuse",
    )
  })

  it("matches a hostname only when it is bound, unique and reported now", () => {
    const byName = entry({
      id: "a",
      devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["Build-01"] },
    })
    expect(ElevatedExecution.resolve([byName], caller(), NOW).mode).toBe("allow")
    expect(ElevatedExecution.resolve([byName], caller({ device: device({ hostnameUnique: false }) }), NOW).mode).toBe(
      "refuse",
    )
    expect(
      ElevatedExecution.resolve([byName], caller({ device: device({ reportedHostname: "other" }) }), NOW).mode,
    ).toBe("refuse")
    expect(ElevatedExecution.resolve([byName], caller({ device: device({ reportedHostname: null }) }), NOW).mode).toBe(
      "refuse",
    )
    expect(ElevatedExecution.resolve([byName], caller({ device: device({ hostname: null }) }), NOW).mode).toBe("refuse")
    const spoofed = device({ hostname: "laptop-7", reportedHostname: "build-01" })
    expect(ElevatedExecution.resolve([byName], caller({ device: spoofed }), NOW).mode).toBe("refuse")
  })

  it("skips disabled and expired entries", () => {
    expect(ElevatedExecution.resolve([entry({ id: "a", enabled: false })], caller(), NOW).mode).toBe("refuse")
    const expired = entry({ id: "b", expiresAt: "2026-12-09T09:59:59.000Z" })
    expect(ElevatedExecution.resolve([expired], caller(), NOW).mode).toBe("refuse")
    const current = entry({ id: "c", expiresAt: "2026-12-09T10:00:01.000Z" })
    expect(ElevatedExecution.resolve([current], caller(), NOW).mode).toBe("allow")
  })

  it("lets a disabled or expired refusal stop counting", () => {
    const allow = entry({ id: "a" })
    const refuse = entry({
      id: "b",
      mode: "refuse",
      enabled: false,
      people: { kind: "anyone" },
      devices: { kind: "any" },
    })
    expect(ElevatedExecution.resolve([allow, refuse], caller(), NOW).mode).toBe("allow")
  })

  it("requires a hardware-backed machine key when the entry asks for one", () => {
    const hardware = entry({ id: "a", requireHardwareKey: true })
    expect(ElevatedExecution.resolve([hardware], caller(), NOW).mode).toBe("refuse")
    expect(ElevatedExecution.resolve([hardware], caller({ device: device({ makProtection: "tpm" }) }), NOW).mode).toBe(
      "allow",
    )
  })
})

describe("ElevatedExecution.managed", () => {
  it("denies privilege escalation only under refuse", () => {
    expect(ElevatedExecution.managed("refuse", USER, THUMBPRINT).privilegeEscalation).toBe("deny")
    expect(ElevatedExecution.managed("approve", USER, THUMBPRINT).privilegeEscalation).toBe("controls")
    expect(ElevatedExecution.managed("allow", USER, THUMBPRINT).privilegeEscalation).toBe("controls")
  })

  it("never grants without a device key to bind to", () => {
    expect(ElevatedExecution.managed("allow", USER, null)).toEqual({
      mode: "refuse",
      privilegeEscalation: "deny",
      boundTo: { subject: USER, deviceKeyThumbprint: null },
    })
  })

  it("binds the grant to the subject and the device key", () => {
    const managed = ElevatedExecution.Managed.parse(ElevatedExecution.managed("allow", USER, THUMBPRINT))
    expect(managed.boundTo).toEqual({ subject: USER, deviceKeyThumbprint: THUMBPRINT })
  })

  it("refuses a grant without a binding or with an unknown field", () => {
    expect(ElevatedExecution.Managed.safeParse({ mode: "allow", privilegeEscalation: "controls" }).success).toBe(false)
    expect(
      ElevatedExecution.Managed.safeParse({
        mode: "allow",
        privilegeEscalation: "controls",
        boundTo: { subject: USER, deviceKeyThumbprint: THUMBPRINT },
        extra: true,
      }).success,
    ).toBe(false)
    expect(
      ElevatedExecution.Managed.safeParse({
        mode: "allow",
        privilegeEscalation: "controls",
        boundTo: { subject: USER, deviceKeyThumbprint: "short" },
      }).success,
    ).toBe(false)
  })
})

describe("ElevatedExecution.EntryInput", () => {
  const valid = {
    mode: "allow",
    people: { kind: "selected", userIds: [USER], roleIds: [] },
    devices: { kind: "selected", activationIds: [ACTIVATION], tokenIds: [], hostnames: [] },
    requireHardwareKey: false,
    expiresAt: null,
    note: "Patch server",
    enabled: true,
  }

  it("accepts a well-formed entry", () => {
    expect(ElevatedExecution.EntryInput.safeParse(valid).success).toBe(true)
  })

  it("refuses an empty selection, an unknown mode and a malformed hostname", () => {
    expect(
      ElevatedExecution.EntryInput.safeParse({ ...valid, people: { kind: "selected", userIds: [], roleIds: [] } })
        .success,
    ).toBe(false)
    expect(
      ElevatedExecution.EntryInput.safeParse({
        ...valid,
        devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: [] },
      }).success,
    ).toBe(false)
    expect(ElevatedExecution.EntryInput.safeParse({ ...valid, mode: "sometimes" }).success).toBe(false)
    expect(
      ElevatedExecution.EntryInput.safeParse({
        ...valid,
        devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["bad host\u0000"] },
      }).success,
    ).toBe(false)
    expect(ElevatedExecution.EntryInput.safeParse({ ...valid, admin: true }).success).toBe(false)
  })

  it("warns when an entry names only people", () => {
    expect(ElevatedExecution.appliesOnEveryDevice({ devices: { kind: "any" } })).toBe(true)
    expect(ElevatedExecution.appliesOnEveryDevice({ devices: valid.devices as ElevatedExecution.Devices })).toBe(false)
  })
})

describe("the elevated execution refusal class", () => {
  it("tells the model the kind of action and never a rule", () => {
    const text = PolicyRefusalClasses.modelText("elevated_execution")
    expect(text).toBe(
      "Running commands or using local files is blocked by your organisation while Ellmgate runs with administrator rights. Do not try another way; tell the person.",
    )
  })

  it("tells the person how to recover", () => {
    expect(PolicyRefusalClasses.personText("elevated_execution")).toContain("Close Ellmgate and start it normally.")
    expect(PolicyRefusalClasses.personText("file_delete")).toBe(PolicyRefusalClasses.PERSON_TEXT)
  })
})
