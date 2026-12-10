import {
  UpdateShareRequest,
  type ShareAccess,
  type ShareAudienceEntry,
} from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { AudienceEntry, AudienceKind } from "@/utils/share-form"

export type AccessKind = ShareAudienceEntry["kind"]

const KIND_OF_PICK: Readonly<Record<AudienceKind, AccessKind>> = {
  users: "user",
  roles: "role",
  departments: "department",
}

const KIND_LABELS: Readonly<Record<AccessKind, string>> = {
  user: "Person",
  role: "Role",
  department: "Department",
}

const MISSING_LABELS: Readonly<Record<AccessKind, string>> = {
  user: "Removed person",
  role: "Removed role",
  department: "Removed department",
}

export function accessKindOf(kind: AudienceKind): AccessKind {
  return KIND_OF_PICK[kind]
}

export function entryKey(entry: Pick<ShareAudienceEntry, "kind" | "id">): string {
  return `${entry.kind}:${entry.id}`
}

export function entryLabel(entry: ShareAudienceEntry): string {
  const name = entry.name?.trim()
  if (name) return name
  const email = entry.email?.trim()
  if (email) return email
  return MISSING_LABELS[entry.kind]
}

export function entryDetail(entry: ShareAudienceEntry): string {
  const email = entry.email?.trim()
  if (entry.kind === "user" && email && entry.name?.trim()) return email
  if (entry.kind === "department" && entry.includeSubDepartments) return "Department and its sub-departments"
  return KIND_LABELS[entry.kind]
}

export function hasAccess(audience: readonly ShareAudienceEntry[], kind: AudienceKind, id: string): boolean {
  const wanted = accessKindOf(kind)
  return audience.some((entry) => entry.kind === wanted && entry.id === id)
}

export function canRemove(audience: readonly ShareAudienceEntry[]): boolean {
  return audience.length > 1
}

export function withoutEntry(
  audience: readonly ShareAudienceEntry[],
  removed: Pick<ShareAudienceEntry, "kind" | "id">,
): ShareAudienceEntry[] {
  return audience.filter((entry) => entryKey(entry) !== entryKey(removed))
}

export function withEntry(audience: readonly ShareAudienceEntry[], added: AudienceEntry): ShareAudienceEntry[] {
  if (hasAccess(audience, added.kind, added.id)) return [...audience]
  return [
    ...audience,
    {
      kind: accessKindOf(added.kind),
      id: added.id,
      name: added.label,
      email: null,
      includeSubDepartments: added.kind === "departments" && added.includeSubDepartments,
    },
  ]
}

export function updateRequestFor(audience: readonly ShareAudienceEntry[]): UpdateShareRequest {
  const ids = (kind: AccessKind) => audience.filter((entry) => entry.kind === kind).map((entry) => entry.id)
  return UpdateShareRequest.parse({
    grants: {
      users: ids("user"),
      roles: ids("role"),
      departments: audience
        .filter((entry) => entry.kind === "department")
        .map((entry) => ({ id: entry.id, includeSubDepartments: entry.includeSubDepartments === true })),
    },
  })
}

export function canAddPeople(access: Pick<ShareAccess, "purpose" | "legalHold">): boolean {
  return access.purpose !== "support" && access.legalHold !== true
}

export function accessErrorMessage(status: number | null): string {
  if (status === 400)
    return "That change was not accepted. Check it against your organisation's sharing policy and try again."
  if (status === 403) return "Sharing is turned off for you by your administrator."
  if (status === 404) return "This chat is no longer shared."
  if (status === 409) return "This shared copy is on legal hold, so who can open it cannot be changed."
  if (status === 429) return "Too many sharing requests. Try again in a minute."
  if (status !== null && status >= 500)
    return "The admin console is unavailable, so nothing changed. Try again shortly."
  return "Something went wrong. Try again."
}
