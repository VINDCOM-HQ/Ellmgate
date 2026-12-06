import { describe, expect, it } from "bun:test"
import { ACTIVATION_PRIVACY_POLICY_URL, activationPrivacyNotice } from "./activation-privacy-notice.ts"

describe("activationPrivacyNotice", () => {
  it("names every detail an activation sends to VINDCOM", () => {
    const notice = activationPrivacyNotice("activate")
    for (const detail of ["sign-in email", "organisation name", "web address", "version", "IP address"]) {
      expect(notice.sent).toContain(detail)
    }
  })

  it("adds the optional notes for an Enterprise interest request", () => {
    expect(activationPrivacyNotice("request").sent).toContain("details you add")
    expect(activationPrivacyNotice("activate").sent).not.toContain("details you add")
  })

  it("says who receives the details, why, and that the request is encrypted only when it is", () => {
    const activate = activationPrivacyNotice("activate")
    const request = activationPrivacyNotice("request")
    expect(activate.purpose).toContain("VINDCOM")
    expect(activate.purpose).toContain("licence")
    expect(request.sent).toContain("encrypted")
    expect(activate.sent).not.toContain("encrypted")
  })

  it("links to the published privacy policy over HTTPS", () => {
    expect(ACTIVATION_PRIVACY_POLICY_URL).toBe("https://ellmgate.ai/privacy")
  })
})
