import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"

export type Mode = ElevatedExecution.Mode
export type BadgeVariant = "green" | "red" | "amber" | "gray" | "blue" | "cyan"

export type EntryView = ElevatedExecution.Entry & {
  readonly createdAt: string
  readonly updatedAt: string
  readonly appliesOnEveryDevice: boolean
}

export type PickerUser = ElevatedExecution.PickerUser
export type PickerRole = ElevatedExecution.PickerRole
export type PickerDevice = ElevatedExecution.PickerDevice
export type PickerGroup = ElevatedExecution.PickerGroup
export type Targets = ElevatedExecution.Targets

export const EMPTY_TARGETS: Targets = { users: [], roles: [], devices: [], groups: [] }

export const MODE_OPTIONS: ReadonlyArray<{ readonly value: Mode; readonly label: string; readonly hint: string }> = [
  {
    value: "refuse",
    label: "Refuse",
    hint: "Local tools are withdrawn while Ellmgate runs elevated. Any matching Refuse wins.",
  },
  {
    value: "approve",
    label: "Allow with approval",
    hint: "Every local tool call asks first and says it runs with administrator rights. Never remembered.",
  },
  {
    value: "allow",
    label: "Allow",
    hint: "Lifts only this gate. Controls, rules, the sandbox and audit still apply.",
  },
]

const MODE_LABELS: Readonly<Record<Mode, string>> = { refuse: "Refuse", approve: "Allow with approval", allow: "Allow" }
const MODE_BADGES: Readonly<Record<Mode, BadgeVariant>> = { refuse: "red", approve: "amber", allow: "green" }

export function modeLabel(mode: Mode): string {
  return MODE_LABELS[mode]
}

export function modeBadge(mode: Mode): BadgeVariant {
  return MODE_BADGES[mode]
}

export type PeopleKind = "anyone" | "selected"
export type DevicesKind = "any" | "selected"

export type FormState = {
  readonly mode: Mode
  readonly peopleKind: PeopleKind
  readonly userIds: readonly string[]
  readonly roleIds: readonly string[]
  readonly devicesKind: DevicesKind
  readonly activationIds: readonly string[]
  readonly tokenIds: readonly string[]
  readonly hostnamesText: string
  readonly requireHardwareKey: boolean
  readonly expiresOn: string
  readonly note: string
  readonly enabled: boolean
}

export function defaultForm(): FormState {
  return {
    mode: "allow",
    peopleKind: "selected",
    userIds: [],
    roleIds: [],
    devicesKind: "selected",
    activationIds: [],
    tokenIds: [],
    hostnamesText: "",
    requireHardwareKey: false,
    expiresOn: "",
    note: "",
    enabled: true,
  }
}

function localDateTimeOf(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

export function formFromEntry(entry: ElevatedExecution.Entry): FormState {
  const people = entry.people.kind === "selected" ? entry.people : { userIds: [], roleIds: [] }
  const devices = entry.devices.kind === "selected" ? entry.devices : { activationIds: [], tokenIds: [], hostnames: [] }
  return {
    mode: entry.mode,
    peopleKind: entry.people.kind,
    userIds: [...people.userIds],
    roleIds: [...people.roleIds],
    devicesKind: entry.devices.kind,
    activationIds: [...devices.activationIds],
    tokenIds: [...devices.tokenIds],
    hostnamesText: devices.hostnames.join("\n"),
    requireHardwareKey: entry.requireHardwareKey,
    expiresOn: entry.expiresAt === null ? "" : localDateTimeOf(entry.expiresAt),
    note: entry.note,
    enabled: entry.enabled,
  }
}

export function hostnamesOf(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\r\n,]+/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    ),
  ]
}

export function invalidHostnames(text: string): string[] {
  return hostnamesOf(text).filter((name) => !ElevatedExecution.HOSTNAME_PATTERN.test(name))
}

function expiresAtOf(expiresOn: string): string | null {
  if (expiresOn.trim() === "") return null
  const date = new Date(expiresOn)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function payloadOf(form: FormState): ElevatedExecution.EntryInput {
  return {
    mode: form.mode,
    people:
      form.peopleKind === "anyone"
        ? { kind: "anyone" }
        : { kind: "selected", userIds: [...form.userIds], roleIds: [...form.roleIds] },
    devices:
      form.devicesKind === "any"
        ? { kind: "any" }
        : {
            kind: "selected",
            activationIds: [...form.activationIds],
            tokenIds: [...form.tokenIds],
            hostnames: hostnamesOf(form.hostnamesText),
          },
    requireHardwareKey: form.requireHardwareKey,
    expiresAt: expiresAtOf(form.expiresOn),
    note: form.note.trim(),
    enabled: form.enabled,
  }
}

export function formProblems(form: FormState, now: Date): string[] {
  const payload = payloadOf(form)
  const people =
    payload.people.kind === "selected" && payload.people.userIds.length + payload.people.roleIds.length === 0
      ? ["Choose at least one person or role, or choose anyone."]
      : []
  const devices =
    payload.devices.kind === "selected" &&
    payload.devices.activationIds.length + payload.devices.tokenIds.length + payload.devices.hostnames.length === 0
      ? ["Choose at least one device, device group or hostname, or choose any enrolled device."]
      : []
  const hosts = invalidHostnames(form.hostnamesText).map((name) => `"${name}" is not a valid hostname.`)
  const expiry =
    form.expiresOn.trim() !== "" && (payload.expiresAt === null || Date.parse(payload.expiresAt) <= now.getTime())
      ? ["The expiry must be in the future."]
      : []
  const note = payload.note.length > ElevatedExecution.NOTE_MAX ? ["The note is longer than 500 characters."] : []
  return [...people, ...devices, ...hosts, ...expiry, ...note]
}

export function everyDeviceWarning(form: FormState): boolean {
  return form.devicesKind === "any" && form.mode !== "refuse"
}

export function toggled(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]
}

export function deviceLabel(device: PickerDevice | undefined, id: string): string {
  if (!device) return `Device ${id.slice(0, 8)} (not active)`
  return device.hostname ?? `Device ${id.slice(0, 8)}`
}

export function peopleSummary(people: ElevatedExecution.People, targets: Targets): string[] {
  if (people.kind === "anyone") return ["Anyone"]
  const users = people.userIds.map((id) => targets.users.find((user) => user.id === id)?.displayName ?? "Unknown person")
  const roles = people.roleIds.map((id) => `Role: ${targets.roles.find((role) => role.id === id)?.name ?? "unknown"}`)
  return [...users, ...roles]
}

export function devicesSummary(devices: ElevatedExecution.Devices, targets: Targets): string[] {
  if (devices.kind === "any") return ["Any enrolled device"]
  const enrolled = devices.activationIds.map((id) =>
    deviceLabel(
      targets.devices.find((device) => device.id === id),
      id,
    ),
  )
  const groups = devices.tokenIds.map(
    (id) => `Group: ${targets.groups.find((group) => group.id === id)?.label ?? "unknown"}`,
  )
  const hosts = devices.hostnames.map((name) => `Hostname: ${name}`)
  return [...enrolled, ...groups, ...hosts]
}

export function expiryLabel(expiresAt: string | null, now: Date): string {
  if (expiresAt === null) return "No expiry"
  const at = new Date(expiresAt)
  return at.getTime() <= now.getTime() ? `Expired ${at.toLocaleString()}` : at.toLocaleString()
}

export function isExpired(expiresAt: string | null, now: Date): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= now.getTime()
}

const WARNING_TEXT: Readonly<Record<string, string>> = {
  device_not_active: "The device is revoked or unenrolled, so no exception applies to it.",
  clone_suspected: "The device is suspected to be a clone, so its exceptions are suspended.",
  hostname_not_unique: "Another active device reports the same hostname, so hostname entries do not match it.",
  no_reported_hostname: "The device has not reported a hostname yet, so hostname entries do not match it.",
  no_group_snapshot: "This person has not signed in since groups were recorded, so role matches may differ.",
  decided_by_default: "No entry matches, so the default Refuse applies.",
}

export function warningText(code: string): string {
  return WARNING_TEXT[code] ?? code
}

const KIND_LABELS: Readonly<Record<string, string>> = {
  system_account: "SYSTEM account",
  service_account: "Service account",
  administrators: "Administrators group",
  full_token: "Full admin token",
  high_integrity: "High integrity",
  privileged_group: "Privileged group",
  privileged_right: "Privileged right",
  root: "root",
  capabilities: "Capabilities",
  userns_root: "Root in a user namespace",
  undetermined: "Could not be determined",
  unsupported_os: "Unsupported OS",
  elevatable: "Can elevate",
  silent_elevation: "Silent elevation",
  root_equivalent_group: "Root-equivalent group",
}

export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind
}

export function canManageElevatedExecution(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_security === true
}
