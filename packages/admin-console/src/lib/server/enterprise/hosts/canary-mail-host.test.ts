import { describe, expect, it, mock } from "bun:test"

const sends: Array<{ tenantId: string; purpose: string; message: unknown }> = []
const resolved: Array<{ tenantId: string; userIds: readonly string[] }> = []
const claims: Array<{ key: string; ttlMs: number }> = []

mock.module("#lib/server/email/mail-sender.ts", () => ({
  sendMail: async (tenantId: string, purpose: string, message: unknown) => {
    sends.push({ tenantId, purpose, message })
    return { status: "sent", recipients: 1 }
  },
}))
mock.module("#lib/server/email/security-recipients.ts", () => ({
  securityRecipientAddresses: async (tenantId: string, userIds: readonly string[]) => {
    resolved.push({ tenantId, userIds })
    return ["security-admin@corp.example"]
  },
}))
mock.module("#lib/server/email/mail-limits.ts", () => ({
  mailLimits: async () => ({
    claim: async (key: string, ttlMs: number) => {
      claims.push({ key, ttlMs })
      return true
    },
  }),
}))
mock.module("#lib/server/enrollment/console-origin.ts", () => ({
  canonicalConsoleUrl: () => "https://console.corp.example",
}))

const { createCanaryMailHost, securityPageUrl } = await import("./canary-mail-host")

describe("canary mail host", () => {
  it("resolves recipients from the console users, sends as a canary message and debounces through the mail limits", async () => {
    const host = createCanaryMailHost()
    expect(await host.recipients("t1", ["u1"])).toEqual(["security-admin@corp.example"])
    expect(await host.send("t1", { to: ["security-admin@corp.example"], subject: "s", text: "t" })).toEqual({
      status: "sent",
      recipients: 1,
    })
    expect(await host.claim("canary-email:t1:k", 900_000)).toBe(true)
    expect(resolved).toEqual([{ tenantId: "t1", userIds: ["u1"] }])
    expect(sends.map((entry) => entry.purpose)).toEqual(["canary"])
    expect(claims).toEqual([{ key: "canary-email:t1:k", ttlMs: 900_000 }])
  })

  it("links to the Security page on the configured console address, or to nothing without one", () => {
    expect(createCanaryMailHost().securityPageUrl()).toBe("https://console.corp.example/security")
    expect(securityPageUrl(null)).toBeNull()
  })
})
