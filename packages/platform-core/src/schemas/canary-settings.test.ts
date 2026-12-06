import { describe, expect, it } from "bun:test"
import { CanarySettings } from "./canary-settings"

const USERINFO = ["user", "pw"].join(":")

describe("CanarySettings", () => {
  it("defaults to a 30 day rotation, a 400 day watch period, no webhook and no email", () => {
    expect(CanarySettings.DEFAULTS).toEqual({
      rotationDays: 30,
      watchDays: 400,
      webhook: { enabled: false, url: null, secretConfigured: false, secretRotatedAt: null },
      email: { enabled: false, recipientUserIds: [] },
    })
  })

  it("holds the rotation interval and watch period to safe bounds", () => {
    for (const rotationDays of [6, 366, 30.5, -1]) {
      expect(CanarySettings.Update.safeParse({ rotationDays }).success).toBe(false)
    }
    for (const watchDays of [29, 1826, 400.5]) {
      expect(CanarySettings.Update.safeParse({ watchDays }).success).toBe(false)
    }
    expect(CanarySettings.Update.safeParse({ rotationDays: 7, watchDays: 1825 }).success).toBe(true)
  })

  it("accepts only an https webhook URL without credentials in it", () => {
    for (const url of [
      "http://hooks.example.com/canary",
      "ftp://hooks.example.com",
      `https://${USERINFO}@hooks.example.com/canary`,
      "not a url",
      `https://hooks.example.com/${"a".repeat(2048)}`,
    ]) {
      expect(CanarySettings.Update.safeParse({ webhook: { url } }).success).toBe(false)
    }
    expect(CanarySettings.Update.safeParse({ webhook: { url: "https://hooks.example.com/canary" } }).success).toBe(true)
    expect(CanarySettings.Update.safeParse({ webhook: { url: null } }).success).toBe(true)
  })

  it("refuses an empty update and unknown fields", () => {
    expect(CanarySettings.Update.safeParse({}).success).toBe(false)
    expect(CanarySettings.Update.safeParse({ rotationDays: 30, secret: "whsec_x" }).success).toBe(false)
    expect(CanarySettings.Update.safeParse({ webhook: { secret: "whsec_x" } }).success).toBe(false)
  })

  it("merges an update over the current settings without touching the secret state", () => {
    const current = {
      ...CanarySettings.DEFAULTS,
      webhook: { enabled: false, url: null, secretConfigured: true, secretRotatedAt: "2026-11-28T00:00:00.000Z" },
    }
    expect(
      CanarySettings.merge(current, { watchDays: 90, webhook: { enabled: true, url: "https://hooks.example.com/c" } }),
    ).toEqual({
      rotationDays: 30,
      watchDays: 90,
      webhook: {
        enabled: true,
        url: "https://hooks.example.com/c",
        secretConfigured: true,
        secretRotatedAt: "2026-11-28T00:00:00.000Z",
      },
      email: { enabled: false, recipientUserIds: [] },
    })
  })

  it("takes email recipients as unique console user ids only, at most 20, never addresses", () => {
    const ids = Array.from({ length: 21 }, (_, i) => `d0000000-0000-4000-8000-${String(i).padStart(12, "0")}`)
    expect(
      CanarySettings.Update.safeParse({ email: { enabled: true, recipientUserIds: ids.slice(0, 20) } }).success,
    ).toBe(true)
    expect(CanarySettings.Update.safeParse({ email: { recipientUserIds: ids } }).success).toBe(false)
    expect(CanarySettings.Update.safeParse({ email: { recipientUserIds: ["admin@example.com"] } }).success).toBe(false)
    expect(CanarySettings.Update.safeParse({ email: { recipientUserIds: [ids[0], ids[0]] } }).success).toBe(false)
    expect(CanarySettings.Update.safeParse({ email: { addresses: ["admin@example.com"] } }).success).toBe(false)
  })

  it("merges email recipients and refuses email switched on with nobody to tell", () => {
    const id = "d0000000-0000-4000-8000-00000000000a"
    const merged = CanarySettings.merge(CanarySettings.DEFAULTS, { email: { enabled: true, recipientUserIds: [id] } })
    expect(merged.email).toEqual({ enabled: true, recipientUserIds: [id] })
    expect(CanarySettings.problemOf(merged)).toBeNull()
    expect(CanarySettings.merge(merged, { email: { enabled: false } }).email).toEqual({
      enabled: false,
      recipientUserIds: [id],
    })
    expect(
      CanarySettings.problemOf({ ...CanarySettings.DEFAULTS, email: { enabled: true, recipientUserIds: [] } }),
    ).toBe("email_recipients_required")
  })

  it("reads stored email recipients defensively", () => {
    const id = "d0000000-0000-4000-8000-00000000000a"
    expect(CanarySettings.emailOf({ emailEnabled: true, emailRecipientUserIds: [id] })).toEqual({
      enabled: true,
      recipientUserIds: [id],
    })
    expect(CanarySettings.emailOf({ emailEnabled: true, emailRecipientUserIds: "nope" })).toEqual({
      enabled: false,
      recipientUserIds: [],
    })
    expect(CanarySettings.emailOf({ emailEnabled: true, emailRecipientUserIds: [] })).toEqual({
      enabled: false,
      recipientUserIds: [],
    })
    expect(CanarySettings.emailOf(undefined)).toEqual(CanarySettings.DEFAULTS.email)
  })

  it("shows the chosen recipients only to a caller who may see them, and the count to everyone", () => {
    const ids = ["d0000000-0000-4000-8000-00000000000a", "d0000000-0000-4000-8000-00000000000b"]
    const settings = { ...CanarySettings.DEFAULTS, email: { enabled: true, recipientUserIds: ids } }
    const full = CanarySettings.view(settings, true)
    expect(full.email).toEqual({ enabled: true, recipientUserIds: ids, recipientCount: 2 })
    const counted = CanarySettings.view(settings, false)
    expect(counted.email).toEqual({ enabled: true, recipientUserIds: [], recipientCount: 2 })
    expect(counted.webhook).toEqual(settings.webhook)
    expect(CanarySettings.Info.safeParse(counted).success).toBe(true)
    expect(CanarySettings.Info.safeParse(settings).success).toBe(true)
    expect(
      CanarySettings.Info.safeParse({ ...settings, email: { ...settings.email, recipientCount: -1 } }).success,
    ).toBe(false)
  })

  it("names what blocks a merged setting", () => {
    const base = CanarySettings.DEFAULTS
    expect(CanarySettings.problemOf({ ...base, rotationDays: 60, watchDays: 30 })).toBe("watch_shorter_than_rotation")
    expect(CanarySettings.problemOf({ ...base, webhook: { ...base.webhook, enabled: true } })).toBe(
      "webhook_url_required",
    )
    expect(
      CanarySettings.problemOf({
        ...base,
        webhook: { ...base.webhook, enabled: true, url: "https://hooks.example.com/c" },
      }),
    ).toBe("webhook_secret_required")
    expect(CanarySettings.problemOf(base)).toBeNull()
  })

  it("reads stored timing defensively, falling back to the defaults for anything out of bounds", () => {
    expect(CanarySettings.timingOf(undefined)).toEqual(CanarySettings.DEFAULT_TIMING)
    expect(CanarySettings.timingOf({ rotationDays: 14, watchDays: 60 })).toEqual({ rotationDays: 14, watchDays: 60 })
    expect(CanarySettings.timingOf({ rotationDays: 1, watchDays: 60 })).toEqual(CanarySettings.DEFAULT_TIMING)
    expect(CanarySettings.timingOf({ rotationDays: 90, watchDays: 60 })).toEqual(CanarySettings.DEFAULT_TIMING)
  })
})
