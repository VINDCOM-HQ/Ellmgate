import { describe, expect, it } from "bun:test"
import { ShadowAiAlerts } from "./shadow-ai-alerts"

const ADMIN = "a1000000-0000-4000-8000-000000000001"

describe("ShadowAiAlerts", () => {
  it("starts with email off and nobody chosen", () => {
    expect(ShadowAiAlerts.DEFAULTS).toEqual({ email: { enabled: false, recipientUserIds: [] } })
  })

  it("merges a partial update and refuses email on with nobody chosen", () => {
    const on = ShadowAiAlerts.merge(ShadowAiAlerts.DEFAULTS, { email: { enabled: true } })
    expect(ShadowAiAlerts.problemOf(on)).toBe("email_recipients_required")
    const chosen = ShadowAiAlerts.merge(on, { email: { recipientUserIds: [ADMIN] } })
    expect(chosen.email).toEqual({ enabled: true, recipientUserIds: [ADMIN] })
    expect(ShadowAiAlerts.problemOf(chosen)).toBeNull()
  })

  it("hides who is chosen from a reader who may not see recipients but keeps the count", () => {
    const settings = { email: { enabled: true, recipientUserIds: [ADMIN] } }
    expect(ShadowAiAlerts.view(settings, false).email).toEqual({
      enabled: true,
      recipientUserIds: [],
      recipientCount: 1,
    })
    expect(ShadowAiAlerts.view(settings, true).email.recipientUserIds).toEqual([ADMIN])
  })

  it("refuses unknown keys, duplicate and non-UUID recipients", () => {
    expect(ShadowAiAlerts.Update.safeParse({ email: { enabled: true, extra: 1 } }).success).toBe(false)
    expect(ShadowAiAlerts.Update.safeParse({ email: { recipientUserIds: [ADMIN, ADMIN] } }).success).toBe(false)
    expect(ShadowAiAlerts.Update.safeParse({ email: { recipientUserIds: ["not-a-uuid"] } }).success).toBe(false)
    expect(ShadowAiAlerts.Update.safeParse({}).success).toBe(false)
  })
})
