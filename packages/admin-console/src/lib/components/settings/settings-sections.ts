import { z } from "zod"
import type { SettingRowCopy } from "./setting-row.ts"
import { TenantSettings } from "#lib/tenant-settings.ts"

export const SettingsSectionId = z.enum([
  "general",
  "session-timeouts",
  "encryption",
  "config-signing",
  "enrolled-devices",
  "session-exports",
  "network-proxy",
  "email",
  "logging",
  "data-retention",
  "infrastructure-status",
])

export type SettingsSectionId = z.infer<typeof SettingsSectionId>

export type SettingsGroupKey = "organisation" | "security" | "network" | "operations"

export type SettingsSection = {
  readonly id: SettingsSectionId
  readonly label: string
  readonly group: SettingsGroupKey
  readonly description?: string
  readonly saveGroup?: "tenant"
  readonly needsRetentionLicence?: boolean
}

export const SETTINGS_GROUPS: readonly { readonly key: SettingsGroupKey; readonly label: string }[] = [
  { key: "organisation", label: "Organisation" },
  { key: "security", label: "Security" },
  { key: "network", label: "Network & email" },
  { key: "operations", label: "Operations" },
]

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "general",
    label: "Tenant",
    group: "organisation",
    description: "The tenant's name and whether it serves AI traffic.",
    saveGroup: "tenant",
  },
  {
    id: "session-timeouts",
    label: "Sign-in sessions",
    group: "organisation",
    description: "How long console and agent sessions last. Every session has an idle timeout and a maximum duration.",
    saveGroup: "tenant",
  },
  {
    id: "encryption",
    label: "Encryption & keys",
    group: "security",
    description: "The keys that encrypt stored secrets, and the deployment recovery key.",
  },
  { id: "config-signing", label: "Config signing", group: "security" },
  { id: "enrolled-devices", label: "Enrolled devices", group: "security" },
  { id: "session-exports", label: "Session exports", group: "security" },
  { id: "network-proxy", label: "Network proxy", group: "network" },
  { id: "email", label: "Email", group: "network" },
  { id: "logging", label: "Logging", group: "operations" },
  { id: "data-retention", label: "Data retention", group: "operations", needsRetentionLicence: true },
  {
    id: "infrastructure-status",
    label: "System status",
    group: "operations",
    description: "Read only. These services are set with environment variables when the console is deployed.",
  },
]

export const TENANT_SAVE_NOTE = "Saves the tenant and sign-in session settings together."

export const READ_ONLY_NOTE = "Read only. Saving needs the Manage the platform permission."

export function visibleSettingsSections(options: { readonly retentionLicensed: boolean }): readonly SettingsSection[] {
  return SETTINGS_SECTIONS.filter((section) => section.needsRetentionLicence !== true || options.retentionLicensed)
}

export function settingsSectionGroups(
  sections: readonly SettingsSection[],
): readonly { readonly key: SettingsGroupKey; readonly label: string; readonly sections: readonly SettingsSection[] }[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: sections.filter((section) => section.group === group.key),
  })).filter((group) => group.sections.length > 0)
}

export function settingsSectionForHash(
  hash: string,
  sections: readonly SettingsSection[],
): SettingsSectionId | null {
  const parsed = SettingsSectionId.safeParse(hash.replace(/^#/, ""))
  if (!parsed.success) return null
  return sections.some((section) => section.id === parsed.data) ? parsed.data : null
}

export function settingsSectionById(id: SettingsSectionId): SettingsSection {
  return SETTINGS_SECTIONS.find((section) => section.id === id) ?? SETTINGS_SECTIONS[0]
}

const TENANT_FIELDS = ["name", "enabled"] as const
const SESSION_FIELDS = [
  "pciMode",
  "consoleIdleTimeoutMinutes",
  "consoleAbsoluteTimeoutHours",
  "agentIdleTimeoutMinutes",
  "agentAbsoluteTimeoutHours",
] as const

export type TenantSectionChanges = Readonly<Record<"general" | "session-timeouts", boolean>>

export function unsavedTenantSections(saved: TenantSettings.Values, current: TenantSettings.Values): TenantSectionChanges {
  return {
    general: TENANT_FIELDS.some((field) => saved[field] !== current[field]),
    "session-timeouts": SESSION_FIELDS.some((field) => saved[field] !== current[field]),
  }
}

export type TenantSettingKey =
  | "name"
  | "slug"
  | "enabled"
  | "pciMode"
  | "consoleIdle"
  | "consoleDuration"
  | "agentIdle"
  | "agentDuration"

export const TENANT_SETTING_COPY: Readonly<Record<TenantSettingKey, SettingRowCopy>> = {
  name: {
    label: "Tenant name",
    help: "The name shown for your organisation in the console.",
  },
  slug: {
    label: "Slug",
    help: "Set when the tenant was created and cannot be changed.",
  },
  enabled: {
    label: "Tenant enabled",
    help: "Turning this off stops all AI traffic until you turn it back on.",
    details: [
      "The gateway refuses every AI request from agents, apps and integration keys while the tenant is disabled.",
      "The admin console stays available so you can enable the tenant again. You are asked to confirm before a disable is saved.",
    ],
  },
  pciMode: {
    label: "PCI mode",
    help: `Caps the console idle timeout at ${TenantSettings.PCI_MAX_CONSOLE_IDLE_MINUTES} minutes and requires a letter and a digit in new local passwords.`,
    details: ["These follow PCI DSS 8.2.8 (idle timeout) and 8.3.6 (password composition)."],
  },
  consoleIdle: {
    label: "Console idle timeout",
    help: "Signs people out of the admin console after this long without activity.",
  },
  consoleDuration: {
    label: "Console session duration",
    help: "Ends every admin console session after this long, however active it is.",
  },
  agentIdle: {
    label: "Agent idle timeout",
    help: "Ends agent sessions after this long without activity.",
  },
  agentDuration: {
    label: "Agent session duration",
    help: "Ends every agent session after this long, however active it is.",
  },
}
