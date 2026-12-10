import { z } from "zod"
import { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"

export type Destination = AuditRecording.Destination

export const USE_DEFAULT = "default"
export type GroupChoice = Destination | typeof USE_DEFAULT

const DESTINATION_LABELS: Readonly<Record<Destination, string>> = {
  both: "Admin console and OS log",
  os_log: "OS log only",
  console: "Admin console only",
}

export const DESTINATION_OPTIONS: readonly { readonly value: Destination; readonly label: string }[] =
  AuditRecording.DESTINATIONS.map((value) => ({ value, label: DESTINATION_LABELS[value] }))

const AuditDestinationGroup = z.object({
  groupId: z.string().min(1),
  label: z.string(),
  tokenClass: z.string(),
  revoked: z.boolean(),
})

export const AuditDestinations = z.object({
  default: AuditRecording.Destination,
  overrides: z.array(
    z.object({ groupId: z.string().min(1), label: z.string(), destination: AuditRecording.Destination }),
  ),
  groups: z.array(AuditDestinationGroup),
})
export type AuditDestinations = z.infer<typeof AuditDestinations>

export type DestinationGroupRow = {
  readonly groupId: string
  readonly label: string
  readonly revoked: boolean
  readonly choice: GroupChoice
}

export type DestinationForm = {
  readonly default: Destination
  readonly groups: Readonly<Record<string, GroupChoice>>
}

export function readAuditDestinations(body: unknown): AuditDestinations | null {
  const parsed = z.object({ data: AuditDestinations }).safeParse(body)
  return parsed.success ? parsed.data.data : null
}

export function destinationLabel(destination: Destination): string {
  return DESTINATION_LABELS[destination]
}

export function canManageDestinations(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_security === true
}

export function groupRows(view: AuditDestinations): DestinationGroupRow[] {
  const chosen = new Map(view.overrides.map((override) => [override.groupId, override.destination]))
  const listed = view.groups.map(
    (group): DestinationGroupRow => ({
      groupId: group.groupId,
      label: group.label,
      revoked: group.revoked,
      choice: chosen.get(group.groupId) ?? USE_DEFAULT,
    }),
  )
  const listedIds = new Set(listed.map((row) => row.groupId))
  const unlisted = view.overrides
    .filter((override) => !listedIds.has(override.groupId))
    .map(
      (override): DestinationGroupRow => ({
        groupId: override.groupId,
        label: override.label,
        revoked: false,
        choice: override.destination,
      }),
    )
  return [...listed, ...unlisted]
}

export function formFrom(view: AuditDestinations): DestinationForm {
  return {
    default: view.default,
    groups: Object.fromEntries(groupRows(view).map((row) => [row.groupId, row.choice])),
  }
}

export function withGroupChoice(form: DestinationForm, groupId: string, choice: GroupChoice): DestinationForm {
  return { ...form, groups: { ...form.groups, [groupId]: choice } }
}

export function withDefault(form: DestinationForm, destination: Destination): DestinationForm {
  return { ...form, default: destination }
}

function isDestination(choice: GroupChoice): choice is Destination {
  return choice !== USE_DEFAULT
}

export function policyFrom(form: DestinationForm): AuditRecording.DestinationPolicy {
  const overrides = Object.entries(form.groups).flatMap(([groupId, choice]) =>
    isDestination(choice) ? [{ groupId, destination: choice }] : [],
  )
  return {
    default: form.default,
    overrides: [...overrides].sort((left, right) => left.groupId.localeCompare(right.groupId)),
  }
}

export function formChanged(form: DestinationForm, view: AuditDestinations): boolean {
  return JSON.stringify(policyFrom(form)) !== JSON.stringify(policyFrom(formFrom(view)))
}

export function choiceLabel(choice: GroupChoice, fallback: Destination): string {
  return isDestination(choice) ? destinationLabel(choice) : `Default (${destinationLabel(fallback)})`
}

export function parseChoice(value: string): GroupChoice {
  const parsed = AuditRecording.Destination.safeParse(value)
  return parsed.success ? parsed.data : USE_DEFAULT
}

export function parseDestination(value: string, fallback: Destination): Destination {
  const parsed = AuditRecording.Destination.safeParse(value)
  return parsed.success ? parsed.data : fallback
}
