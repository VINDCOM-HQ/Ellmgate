import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

export type ClientApp = AgentHarness.ClientApp

export interface AvailabilityForm {
  appsLimited: boolean
  apps: ClientApp[]
  userIds: string[]
  roleIds: string[]
  departmentIds: string[]
}

export type AudienceOption = { readonly id: string; readonly label: string; readonly detail?: string }

export type AudienceTargets = {
  readonly users: readonly AudienceOption[]
  readonly roles: readonly AudienceOption[]
  readonly departments: readonly AudienceOption[]
}

export const EMPTY_TARGETS: AudienceTargets = { users: [], roles: [], departments: [] }

export const APP_LABELS: Readonly<Record<ClientApp, string>> = {
  desktop: "Desktop",
  tui: "Terminal (TUI)",
  vscode: "VS Code",
  webui: "Web chat",
  bots: "Bots",
}

export const CLIENT_APPS: readonly ClientApp[] = AgentHarness.ClientApp.options

export function availabilityForm(stored: AgentHarness.Availability | null | undefined): AvailabilityForm {
  return {
    appsLimited: stored?.apps !== undefined,
    apps: [...(stored?.apps ?? [])],
    userIds: [...(stored?.userIds ?? [])],
    roleIds: [...(stored?.roleIds ?? [])],
    departmentIds: [...(stored?.departmentIds ?? [])],
  }
}

const listed = <K extends string>(key: K, ids: readonly string[]): Partial<Record<K, string[]>> =>
  ids.length === 0 ? {} : ({ [key]: [...ids] } as Partial<Record<K, string[]>>)

export function availabilityValue(form: AvailabilityForm): AgentHarness.Availability | null {
  const value: AgentHarness.Availability = {
    ...(form.appsLimited ? { apps: CLIENT_APPS.filter((app) => form.apps.includes(app)) } : {}),
    ...listed("userIds", form.userIds),
    ...listed("roleIds", form.roleIds),
    ...listed("departmentIds", form.departmentIds),
  }
  return Object.keys(value).length === 0 ? null : value
}

const count = (value: number, one: string, many: string): string => `${value} ${value === 1 ? one : many}`

export function appsSummary(apps: readonly ClientApp[] | undefined): string {
  if (apps === undefined) return "Every app"
  if (apps.length === 0) return "No app"
  return apps.map((app) => APP_LABELS[app]).join(", ")
}

export function audienceSummary(audience: AgentHarness.Audience | null | undefined): string {
  const parts = [
    audience?.userIds?.length ? count(audience.userIds.length, "person", "people") : null,
    audience?.roleIds?.length ? count(audience.roleIds.length, "role", "roles") : null,
    audience?.departmentIds?.length ? count(audience.departmentIds.length, "department", "departments") : null,
  ].filter((part): part is string => part !== null)
  return parts.length === 0 ? "Everyone" : parts.join(", ")
}

export function availabilitySummary(stored: AgentHarness.Availability | null | undefined): string {
  return `${appsSummary(stored?.apps)}; ${audienceSummary(stored)}`
}
