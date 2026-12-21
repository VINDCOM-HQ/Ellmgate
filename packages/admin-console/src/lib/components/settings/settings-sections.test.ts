import { describe, expect, it } from "bun:test"
import { isSingleSentence } from "./setting-row.ts"
import { ENCRYPTION_KEYS_COPY, cancelRotationWarning, keyProviderLabel } from "./encryption-keys-copy.ts"
import {
  READ_ONLY_NOTE,
  SETTINGS_SECTIONS,
  TENANT_SAVE_NOTE,
  TENANT_SETTING_COPY,
  settingsSectionById,
  settingsSectionForHash,
  settingsSectionGroups,
  unsavedTenantSections,
  visibleSettingsSections,
} from "./settings-sections.ts"
import { TenantSettings } from "#lib/tenant-settings.ts"

const SAVED: TenantSettings.Values = {
  name: "Example Org",
  slug: "example-org",
  enabled: true,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 8,
  agentIdleTimeoutMinutes: 60,
  agentAbsoluteTimeoutHours: 24,
  pciMode: false,
}

describe("settings sections", () => {
  it("groups the sections in menu order, with Encryption & keys first under Security", () => {
    const groups = settingsSectionGroups(visibleSettingsSections({ retentionLicensed: true }))
    expect(groups.map((group) => [group.label, group.sections.map((section) => section.id)])).toEqual([
      ["Organisation", ["general", "session-timeouts"]],
      ["Security", ["encryption", "config-signing", "enrolled-devices", "session-exports"]],
      ["Network & email", ["network-proxy", "email"]],
      ["Operations", ["logging", "data-retention", "infrastructure-status"]],
    ])
  })

  it("hides Data retention unless its Enterprise licence is active", () => {
    const community = visibleSettingsSections({ retentionLicensed: false }).map((section) => section.id)
    expect(community).not.toContain("data-retention")
    expect(community).toContain("encryption")
  })

  it("opens the section named in the address, keeping old links working", () => {
    const visible = visibleSettingsSections({ retentionLicensed: false })
    for (const id of ["general", "session-timeouts", "encryption", "config-signing", "enrolled-devices", "network-proxy", "email", "logging", "session-exports", "infrastructure-status"]) {
      expect(settingsSectionForHash(`#${id}`, visible)).toBe(id)
    }
    expect(settingsSectionForHash("#data-retention", visible)).toBeNull()
    expect(settingsSectionForHash("#data-retention", SETTINGS_SECTIONS)).toBe("data-retention")
    expect(settingsSectionForHash("", visible)).toBeNull()
    expect(settingsSectionForHash("#unknown", visible)).toBeNull()
  })

  it("shares one save between Tenant and Sign-in sessions", () => {
    expect(SETTINGS_SECTIONS.filter((section) => section.saveGroup === "tenant").map((section) => section.id)).toEqual([
      "general",
      "session-timeouts",
    ])
    expect(TENANT_SAVE_NOTE).toBe("Saves the tenant and sign-in session settings together.")
    expect(READ_ONLY_NOTE).toBe("Read only. Saving needs the Manage the platform permission.")
  })

  it("describes Encryption & keys as the deployment's own keys", () => {
    expect(settingsSectionById("encryption").label).toBe("Encryption & keys")
    expect(settingsSectionById("encryption").description).toContain("encrypt stored secrets")
  })
})

describe("unsavedTenantSections", () => {
  it("reports nothing while the form matches what was saved", () => {
    expect(unsavedTenantSections(SAVED, { ...SAVED })).toEqual({ general: false, "session-timeouts": false })
  })

  it("marks only the section whose setting changed", () => {
    expect(unsavedTenantSections(SAVED, { ...SAVED, name: "Renamed" })).toEqual({ general: true, "session-timeouts": false })
    expect(unsavedTenantSections(SAVED, { ...SAVED, enabled: false })).toEqual({ general: true, "session-timeouts": false })
    expect(unsavedTenantSections(SAVED, { ...SAVED, agentIdleTimeoutMinutes: 15 })).toEqual({ general: false, "session-timeouts": true })
    expect(unsavedTenantSections(SAVED, TenantSettings.withPciMode(SAVED, true))).toEqual({ general: false, "session-timeouts": true })
  })
})

describe("tenant setting copy", () => {
  it("keeps each setting's help to one sentence", () => {
    for (const copy of Object.values(TENANT_SETTING_COPY)) {
      expect(isSingleSentence(copy.help)).toBe(true)
    }
  })

  it("keeps the warnings that matter in view", () => {
    expect(TENANT_SETTING_COPY.enabled.help).toBe("Turning this off stops all AI traffic until you turn it back on.")
    expect(TENANT_SETTING_COPY.enabled.details?.join(" ")).toContain("refuses every AI request")
    expect(TENANT_SETTING_COPY.pciMode.help).toContain(`${TenantSettings.PCI_MAX_CONSOLE_IDLE_MINUTES} minutes`)
    expect(TENANT_SETTING_COPY.slug.help).toContain("cannot be changed")
  })
})

describe("encryption and keys copy", () => {
  it("warns that losing the key-encryption key loses every stored secret", () => {
    expect(ENCRYPTION_KEYS_COPY.providerHelp).toContain("Without it no stored secret can be decrypted")
    expect(ENCRYPTION_KEYS_COPY.providerHelp).toContain("back it up apart from the database")
    expect(ENCRYPTION_KEYS_COPY.providerChange).toContain("KEY_PROVIDER")
  })

  it("keeps the rotation, compromise and audit warnings", () => {
    expect(ENCRYPTION_KEYS_COPY.rotateHelp).toContain("Secrets stay readable throughout")
    expect(ENCRYPTION_KEYS_COPY.rotateWarning).toContain("suspect the key is compromised")
    expect(ENCRYPTION_KEYS_COPY.rotateAudited).toContain("Audit Trail")
    expect(ENCRYPTION_KEYS_COPY.readOnly).toBe("Read only. Rotating the data key needs the Manage the platform permission.")
    expect(cancelRotationWarning(3, 4)).toBe(
      "Cancelling keeps key version 3 active. Secrets already moved to key version 4 stay readable, and the next rotation moves them on.",
    )
  })

  it("names the key provider", () => {
    expect(keyProviderLabel("builtin")).toBe("Built-in (local ENCRYPTION_KEY)")
    expect(keyProviderLabel("aws-kms")).toBe("AWS KMS")
    expect(keyProviderLabel("custom")).toBe("custom")
    expect(keyProviderLabel(null)).toBe("Unknown")
  })
})
