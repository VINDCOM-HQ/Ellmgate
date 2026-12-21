import { z } from "zod"
import { canManageElevatedExecution, defaultForm, type FormState, type Targets } from "./elevated-execution-view"

export const ELEVATED_SHORTCUT_LABEL = "Allow elevated execution…"
export const ELEVATED_SHORTCUT_HINT = "Opens Elevated execution with this device selected."
export const PRESELECT_DEVICE_PARAM = "device"
export const PRESELECT_PERSON_PARAM = "person"

const ELEVATED_EXECUTION_PATH = "/elevated-execution/new"
const Id = z.string().uuid()

export type ReadableParams = Pick<URLSearchParams, "getAll" | "has">

export type ShortcutRegistration = {
  readonly agentType: string
  readonly enrollmentActivationId: string | null
  readonly userId: string
}

function idOf(value: string | null | undefined): string | null {
  const parsed = Id.safeParse(value)
  return parsed.success ? parsed.data.toLowerCase() : null
}

export function elevatedShortcutHref(
  registration: ShortcutRegistration,
  flags: Readonly<Record<string, boolean>> | undefined,
): string | null {
  if (!canManageElevatedExecution(flags) || registration.agentType === "integration") return null
  const device = idOf(registration.enrollmentActivationId)
  if (device === null) return null
  const person = idOf(registration.userId)
  const query = new URLSearchParams({ [PRESELECT_DEVICE_PARAM]: device })
  if (person !== null) query.set(PRESELECT_PERSON_PARAM, person)
  return `${ELEVATED_EXECUTION_PATH}?${query.toString()}`
}

function singleParam(params: ReadableParams, name: string): string | null {
  const values = params.getAll(name)
  return values.length === 1 ? (values[0] ?? null) : null
}

export function preselectedForm(params: ReadableParams, targets: Targets): FormState | null {
  const device = idOf(singleParam(params, PRESELECT_DEVICE_PARAM))
  if (device === null || !targets.devices.some((candidate) => candidate.id.toLowerCase() === device)) return null
  const person = idOf(singleParam(params, PRESELECT_PERSON_PARAM))
  const known = person !== null && targets.users.some((user) => user.id.toLowerCase() === person)
  return {
    ...defaultForm(),
    mode: "approve",
    userIds: known && person !== null ? [person] : [],
    activationIds: [device],
  }
}

export function hasPreselection(params: ReadableParams): boolean {
  return params.has(PRESELECT_DEVICE_PARAM) || params.has(PRESELECT_PERSON_PARAM)
}

export function withoutPreselection(href: string): URL {
  const next = new URL(href)
  next.searchParams.delete(PRESELECT_DEVICE_PARAM)
  next.searchParams.delete(PRESELECT_PERSON_PARAM)
  return next
}
