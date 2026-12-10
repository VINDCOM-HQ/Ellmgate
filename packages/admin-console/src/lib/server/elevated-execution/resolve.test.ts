import { describe, expect, it, mock } from "bun:test"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import type { ActivationFacts, DeviceFacts, ProvedEnrollment } from "./device"

function refuseDatabase(): never {
  throw new Error("the resolver tests use injected sources")
}

mock.module("#db", () => ({ db: refuseDatabase, withTenantDbTransaction: refuseDatabase }))

const { proofOf, callerDevice } = await import("./device")
const { resolveElevatedExecution, elevatedExecutionEtagPart } = await import("./resolve")

const TENANT = "a1000000-0000-4000-8000-000000000001"
const USER = "b1000000-0000-4000-8000-000000000001"
const OTHER_USER = "b2000000-0000-4000-8000-000000000002"
const ROLE = "c1000000-0000-4000-8000-000000000001"
const ACTIVATION = "d1000000-0000-4000-8000-000000000001"
const TOKEN = "e1000000-0000-4000-8000-000000000001"
const DEVICE_THUMB = "D".repeat(43)
const USER_KEY_THUMB = "U".repeat(43)
const NOW = new Date("2026-12-09T00:00:00.000Z")

const ACTIVE: ActivationFacts = {
  id: ACTIVATION,
  tokenId: TOKEN,
  status: "active",
  hostname: "build-01",
  makProtection: "software",
}

function facts(overrides: Partial<DeviceFacts> = {}, activation: ActivationFacts | null = ACTIVE): DeviceFacts {
  return {
    findActivation: async (tenantId, id) => (tenantId === TENANT && id === activation?.id ? activation : null),
    activeHostnameCount: async () => 1,
    cloneSuspected: async () => false,
    ...overrides,
  }
}

const deviceProof: ProvedEnrollment = {
  activation: { id: ACTIVATION, deviceKeyThumbprint: DEVICE_THUMB },
  userKey: null,
}

const userKeyProof: ProvedEnrollment = {
  activation: null,
  userKey: { key: { activationId: ACTIVATION, keyThumbprint: USER_KEY_THUMB } },
}

function entry(overrides: Partial<ElevatedExecution.Entry> = {}): ElevatedExecution.Entry {
  return {
    id: "f1000000-0000-4000-8000-000000000001",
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

async function resolveWith(
  entries: readonly ElevatedExecution.Entry[],
  options: {
    readonly enrollment?: ProvedEnrollment
    readonly device?: DeviceFacts
    readonly userId?: string | null
    readonly roleIds?: readonly string[]
    readonly reportedHostname?: string | null
    readonly failEntries?: boolean
  } = {},
) {
  return resolveElevatedExecution(
    {
      tenantId: TENANT,
      subject: options.userId ?? USER,
      userId: options.userId === undefined ? USER : options.userId,
      roleIds: options.roleIds ?? [],
      enrollment: "enrollment" in options ? options.enrollment : deviceProof,
      reportedHostname: options.reportedHostname === undefined ? "build-01" : options.reportedHostname,
    },
    {
      entries: async () => {
        if (options.failEntries) throw new Error("database unavailable")
        return entries
      },
      device: options.device ?? facts(),
      now: () => NOW,
    },
  )
}

describe("proofOf", () => {
  it("binds to the per-user key when the request was proved by one", () => {
    expect(proofOf(userKeyProof)).toEqual({ activationId: ACTIVATION, keyThumbprint: USER_KEY_THUMB })
  })

  it("binds to the activation device key otherwise", () => {
    expect(proofOf(deviceProof)).toEqual({ activationId: ACTIVATION, keyThumbprint: DEVICE_THUMB })
  })

  it("has no device and no key without an enrolment proof", () => {
    expect(proofOf(undefined)).toEqual({ activationId: null, keyThumbprint: null })
    expect(proofOf({ activation: null, userKey: null })).toEqual({ activationId: null, keyThumbprint: null })
  })
})

describe("callerDevice", () => {
  it("is null for an activation of another tenant", async () => {
    const device = await callerDevice("f9000000-0000-4000-8000-000000000009", ACTIVATION, "build-01", NOW, facts())
    expect(device).toBeNull()
  })

  it("marks the hostname unique only when exactly one active activation holds it", async () => {
    const unique = await callerDevice(TENANT, ACTIVATION, "build-01", NOW, facts())
    const shared = await callerDevice(TENANT, ACTIVATION, "build-01", NOW, facts({ activeHostnameCount: async () => 2 }))
    expect(unique?.hostnameUnique).toBe(true)
    expect(shared?.hostnameUnique).toBe(false)
  })
})

describe("resolveElevatedExecution", () => {
  it("refuses with no entries, bound to the signed subject and the proving key", async () => {
    const resolved = await resolveWith([])
    expect(resolved.managed).toEqual({
      mode: "refuse",
      privilegeEscalation: "deny",
      boundTo: { subject: USER, deviceKeyThumbprint: DEVICE_THUMB },
    })
    expect(resolved.decidedBy).toBeNull()
  })

  it("allows the named person on the named device", async () => {
    const resolved = await resolveWith([entry()])
    expect(resolved.managed.mode).toBe("allow")
    expect(resolved.managed.privilegeEscalation).toBe("controls")
    expect(resolved.decidedBy).toBe(entry().id)
  })

  it("binds to the per-user key thumbprint when a user key proved the request", async () => {
    const resolved = await resolveWith([entry()], { enrollment: userKeyProof })
    expect(resolved.managed.boundTo.deviceKeyThumbprint).toBe(USER_KEY_THUMB)
    expect(resolved.managed.mode).toBe("allow")
  })

  it("refuses an unenrolled device even for an entry on any device", async () => {
    const resolved = await resolveWith([entry({ devices: { kind: "any" } })], { enrollment: undefined })
    expect(resolved.managed.mode).toBe("refuse")
    expect(resolved.managed.boundTo.deviceKeyThumbprint).toBeNull()
  })

  it("refuses another person on the same device", async () => {
    const resolved = await resolveWith([entry()], { userId: OTHER_USER })
    expect(resolved.managed.mode).toBe("refuse")
  })

  it("matches a role", async () => {
    const byRole = entry({ people: { kind: "selected", userIds: [], roleIds: [ROLE] } })
    expect((await resolveWith([byRole], { userId: OTHER_USER, roleIds: [ROLE] })).managed.mode).toBe("allow")
  })

  it("lets any matching Refuse win over an Allow", async () => {
    const refuse = entry({ id: "f2000000-0000-4000-8000-000000000002", mode: "refuse", people: { kind: "anyone" } })
    const resolved = await resolveWith([entry(), refuse])
    expect(resolved.managed.mode).toBe("refuse")
    expect(resolved.decidedBy).toBe(refuse.id)
  })

  it("picks Allow with approval over Allow", async () => {
    const approve = entry({ id: "f3000000-0000-4000-8000-000000000003", mode: "approve" })
    expect((await resolveWith([entry(), approve])).managed.mode).toBe("approve")
  })

  it("matches a device group by the activation's enrolment token", async () => {
    const group = entry({ devices: { kind: "selected", activationIds: [], tokenIds: [TOKEN], hostnames: [] } })
    expect((await resolveWith([group])).managed.mode).toBe("allow")
  })

  it("matches a hostname only when bound, unique and reported now", async () => {
    const byHost = entry({ devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["BUILD-01"] } })
    expect((await resolveWith([byHost])).managed.mode).toBe("allow")
    expect((await resolveWith([byHost], { reportedHostname: "other-host" })).managed.mode).toBe("refuse")
    expect((await resolveWith([byHost], { reportedHostname: null })).managed.mode).toBe("refuse")
    const duplicate = facts({ activeHostnameCount: async () => 2 })
    expect((await resolveWith([byHost], { device: duplicate })).managed.mode).toBe("refuse")
  })

  it("refuses a hostname entry when the reported hostname is spoofed onto another device", async () => {
    const byHost = entry({ devices: { kind: "selected", activationIds: [], tokenIds: [], hostnames: ["prod-db"] } })
    expect((await resolveWith([byHost], { reportedHostname: "prod-db" })).managed.mode).toBe("refuse")
  })

  it("suspends exceptions on a revoked, unenrolled or clone-suspected device", async () => {
    const revoked = facts({}, { ...ACTIVE, status: "revoked" })
    const unenrolled = facts({}, { ...ACTIVE, status: "unenrolled" })
    const clone = facts({ cloneSuspected: async () => true })
    for (const device of [revoked, unenrolled, clone]) {
      expect((await resolveWith([entry({ devices: { kind: "any" } })], { device })).managed.mode).toBe("refuse")
    }
  })

  it("needs a TPM-held machine key when the entry requires one", async () => {
    const hardware = entry({ requireHardwareKey: true })
    expect((await resolveWith([hardware])).managed.mode).toBe("refuse")
    const tpm = facts({}, { ...ACTIVE, makProtection: "tpm" })
    expect((await resolveWith([hardware], { device: tpm })).managed.mode).toBe("allow")
  })

  it("ignores expired and disabled entries", async () => {
    expect((await resolveWith([entry({ expiresAt: "2026-12-08T00:00:00.000Z" })])).managed.mode).toBe("refuse")
    expect((await resolveWith([entry({ expiresAt: "2026-12-10T00:00:00.000Z" })])).managed.mode).toBe("allow")
    expect((await resolveWith([entry({ enabled: false })])).managed.mode).toBe("refuse")
  })

  it("delivers refuse when the entries cannot be read", async () => {
    const resolved = await resolveWith([entry()], { failEntries: true })
    expect(resolved.managed.mode).toBe("refuse")
    expect(resolved.managed.boundTo.deviceKeyThumbprint).toBe(DEVICE_THUMB)
  })

  it("changes the ETag part when the decision, the deciding entry or the activation changes", async () => {
    const allowed = await resolveWith([entry()])
    const refused = await resolveWith([])
    const expired = await resolveWith([entry({ expiresAt: "2026-12-08T00:00:00.000Z" })])
    const other = entry({ id: "f4000000-0000-4000-8000-000000000004" })
    const otherDecider = await resolveWith([other])
    expect(allowed.etagPart).not.toBe(refused.etagPart)
    expect(expired.etagPart).toBe(refused.etagPart)
    expect(otherDecider.etagPart).not.toBe(allowed.etagPart)
    expect(elevatedExecutionEtagPart(allowed.managed, allowed.decidedBy, "another")).not.toBe(allowed.etagPart)
  })
})
