import z from "zod"

export namespace ElevatedExecution {
  export const MODES = ["refuse", "approve", "allow"] as const
  export const Mode = z.enum(MODES)
  export type Mode = z.infer<typeof Mode>
  export const DEFAULT_MODE: Mode = "refuse"

  export const PRIVILEGE_ESCALATION = ["deny", "controls"] as const
  export const PrivilegeEscalation = z.enum(PRIVILEGE_ESCALATION)
  export type PrivilegeEscalation = z.infer<typeof PrivilegeEscalation>

  export const ELEVATING_KINDS = [
    "system_account",
    "service_account",
    "administrators",
    "full_token",
    "high_integrity",
    "privileged_group",
    "privileged_right",
    "root",
    "capabilities",
    "userns_root",
    "undetermined",
    "unsupported_os",
  ] as const
  export const SIGNAL_KINDS = ["elevatable", "silent_elevation", "root_equivalent_group"] as const
  export const PRIVILEGE_KINDS = [...ELEVATING_KINDS, ...SIGNAL_KINDS] as const
  export const PrivilegeKind = z.enum(PRIVILEGE_KINDS)
  export type PrivilegeKind = z.infer<typeof PrivilegeKind>

  export const Reported = z.strictObject({
    elevated: z.boolean(),
    kinds: z.array(PrivilegeKind).max(PRIVILEGE_KINDS.length),
  })
  export type Reported = z.infer<typeof Reported>

  export const THUMBPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/
  export const Thumbprint = z.string().regex(THUMBPRINT_PATTERN)

  export const SUBJECT_MAX = 512
  export const BoundTo = z.strictObject({
    subject: z.string().min(1).max(SUBJECT_MAX),
    deviceKeyThumbprint: Thumbprint.nullable(),
  })
  export type BoundTo = z.infer<typeof BoundTo>

  export const Managed = z.strictObject({
    mode: Mode,
    privilegeEscalation: PrivilegeEscalation,
    boundTo: BoundTo,
  })
  export type Managed = z.infer<typeof Managed>

  export const HOSTNAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/
  export const Hostname = z.string().regex(HOSTNAME_PATTERN)
  export const NOTE_MAX = 500
  export const SELECTION_MAX = 500

  const Ids = z.array(z.string().uuid()).max(SELECTION_MAX)

  export const People = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("anyone") }),
    z
      .strictObject({ kind: z.literal("selected"), userIds: Ids, roleIds: Ids })
      .refine((people) => people.userIds.length + people.roleIds.length > 0, {
        message: "Choose at least one person or role",
      }),
  ])
  export type People = z.infer<typeof People>

  export const Devices = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("any") }),
    z
      .strictObject({
        kind: z.literal("selected"),
        activationIds: Ids,
        tokenIds: Ids,
        hostnames: z.array(Hostname).max(SELECTION_MAX),
      })
      .refine((devices) => devices.activationIds.length + devices.tokenIds.length + devices.hostnames.length > 0, {
        message: "Choose at least one device, device group or hostname",
      }),
  ])
  export type Devices = z.infer<typeof Devices>

  export const EntryInput = z.strictObject({
    mode: Mode,
    people: People,
    devices: Devices,
    requireHardwareKey: z.boolean(),
    expiresAt: z.string().datetime().nullable(),
    note: z.string().max(NOTE_MAX),
    enabled: z.boolean(),
  })
  export type EntryInput = z.infer<typeof EntryInput>

  export type Entry = EntryInput & { readonly id: string }

  export type CallerDevice = {
    readonly activationId: string
    readonly tokenId: string
    readonly active: boolean
    readonly hostname: string | null
    readonly hostnameUnique: boolean
    readonly reportedHostname: string | null
    readonly makProtection: "tpm" | "software" | null
    readonly cloneSuspected: boolean
  }

  export type Caller = {
    readonly userId: string | null
    readonly roleIds: readonly string[]
    readonly device: CallerDevice | null
  }

  export type Resolution = { readonly mode: Mode; readonly decidedBy: string | null }

  export type PickerUser = { readonly id: string; readonly displayName: string; readonly email: string }
  export type PickerRole = { readonly id: string; readonly name: string }
  export type PickerDevice = {
    readonly id: string
    readonly hostname: string | null
    readonly platform: string | null
    readonly makProtection: "tpm" | "software" | null
    readonly tokenId: string
    readonly scope: string | null
    readonly lastHeartbeatAt: string | null
  }
  export type PickerGroup = { readonly id: string; readonly label: string; readonly tokenClass: string }

  export type Targets = {
    readonly users: readonly PickerUser[]
    readonly roles: readonly PickerRole[]
    readonly devices: readonly PickerDevice[]
    readonly groups: readonly PickerGroup[]
  }

  const STRICTNESS: Readonly<Record<Mode, number>> = { allow: 0, approve: 1, refuse: 2 }

  export function stricter(first: Mode, second: Mode): Mode {
    return STRICTNESS[second] > STRICTNESS[first] ? second : first
  }

  function sameHost(first: string, second: string): boolean {
    return first.toLowerCase() === second.toLowerCase()
  }

  function hostnameMatches(hostnames: readonly string[], device: CallerDevice): boolean {
    const bound = device.hostname
    const reported = device.reportedHostname
    if (bound === null || reported === null || !device.hostnameUnique) return false
    if (!sameHost(bound, reported)) return false
    return hostnames.some((name) => sameHost(name, bound))
  }

  export function personMatches(people: People, caller: Caller): boolean {
    if (people.kind === "anyone") return true
    const byUser = caller.userId !== null && people.userIds.includes(caller.userId)
    return byUser || people.roleIds.some((role) => caller.roleIds.includes(role))
  }

  export function deviceMatches(entry: Pick<EntryInput, "devices" | "requireHardwareKey">, device: CallerDevice | null): boolean {
    if (device === null || !device.active || device.cloneSuspected) return false
    if (entry.requireHardwareKey && device.makProtection !== "tpm") return false
    const devices = entry.devices
    if (devices.kind === "any") return true
    return (
      devices.activationIds.includes(device.activationId) ||
      devices.tokenIds.includes(device.tokenId) ||
      hostnameMatches(devices.hostnames, device)
    )
  }

  export function isLive(entry: Pick<EntryInput, "enabled" | "expiresAt">, now: Date): boolean {
    if (!entry.enabled) return false
    return entry.expiresAt === null || Date.parse(entry.expiresAt) > now.getTime()
  }

  export function entryMatches(entry: Entry, caller: Caller, now: Date): boolean {
    return isLive(entry, now) && personMatches(entry.people, caller) && deviceMatches(entry, caller.device)
  }

  export function resolve(entries: readonly Entry[], caller: Caller, now: Date): Resolution {
    const matched = entries.filter((entry) => entryMatches(entry, caller, now))
    if (matched.length === 0) return { mode: DEFAULT_MODE, decidedBy: null }
    return matched.reduce<Resolution>(
      (current, entry) =>
        current.decidedBy === null || STRICTNESS[entry.mode] > STRICTNESS[current.mode]
          ? { mode: entry.mode, decidedBy: entry.id }
          : current,
      { mode: "allow", decidedBy: null },
    )
  }

  export function privilegeEscalationFor(mode: Mode): PrivilegeEscalation {
    return mode === "refuse" ? "deny" : "controls"
  }

  export function managed(mode: Mode, subject: string, deviceKeyThumbprint: string | null): Managed {
    const delivered: Mode = deviceKeyThumbprint === null ? "refuse" : mode
    return {
      mode: delivered,
      privilegeEscalation: privilegeEscalationFor(delivered),
      boundTo: { subject, deviceKeyThumbprint },
    }
  }

  export function appliesOnEveryDevice(entry: { readonly devices: Devices }): boolean {
    return entry.devices.kind === "any"
  }
}
