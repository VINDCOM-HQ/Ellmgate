import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DeviceHeartbeat } from "../device-api/heartbeat"
import { License } from "./license"
import { LicenseStanding } from "./license-standing"

const standingSource = readFileSync(join(import.meta.dir, "license-standing.ts"), "utf8")
const heartbeatSource = readFileSync(join(import.meta.dir, "..", "device-api", "heartbeat.ts"), "utf8")

describe("the licence standing schemas", () => {
  it("are the ones the licence namespace re-exports", () => {
    expect(License.TierSchema).toBe(LicenseStanding.TierSchema)
    expect(License.StatusSchema).toBe(LicenseStanding.StatusSchema)
    expect(License.TierValues).toBe(LicenseStanding.TierValues)
    expect(License.StatusValues).toBe(LicenseStanding.StatusValues)
  })

  it("name the tiers and statuses and nothing else", () => {
    expect([...LicenseStanding.TierValues]).toEqual(["community", "enterprise"])
    expect([...LicenseStanding.StatusValues]).toEqual(["active", "suspended", "expired", "revoked", "grace_period"])
    expect(Object.keys(LicenseStanding).sort()).toEqual(["StatusSchema", "StatusValues", "TierSchema", "TierValues"])
  })

  it("carry no feature catalogue or console route, so a client that reads them bundles neither", () => {
    expect(standingSource).not.toMatch(/import .*["']\.\/license["']/)
    for (const marker of ["href", "feature", ...License.ENTERPRISE_NAV_ROUTES.map((route) => route.href)]) {
      expect(standingSource).not.toContain(marker)
    }
    for (const entry of License.FEATURE_CATALOG) expect(standingSource).not.toContain(entry.key)
  })
})

describe("the device heartbeat contract", () => {
  it("reads the licence tier and status from the standing module, not the licence namespace", () => {
    expect(heartbeatSource).toContain('from "@vindcom/platform-core/schemas/license-standing"')
    expect(heartbeatSource).not.toMatch(/schemas\/license["']/)
  })

  it("still accepts every tier and status in the licence state", () => {
    for (const tier of LicenseStanding.TierValues) {
      expect(DeviceHeartbeat.LicenseState.shape.tier.safeParse(tier).success).toBe(true)
    }
    for (const status of LicenseStanding.StatusValues) {
      expect(DeviceHeartbeat.LicenseState.shape.status.safeParse(status).success).toBe(true)
    }
    expect(DeviceHeartbeat.LicenseState.shape.tier.safeParse("platinum").success).toBe(false)
  })
})
