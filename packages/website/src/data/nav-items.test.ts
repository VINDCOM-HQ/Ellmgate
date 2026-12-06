import { describe, expect, it } from "bun:test"
import {
  CONTACT_URL,
  DEMO_URL,
  DISCORD_URL,
  DOCS_INSTALL_URL,
  DOCS_LICENSING_URL,
  DOCS_SECURITY_URL,
  LINKEDIN_URL,
  REPO_URL,
  SECURITY_POLICY_URL,
  VINDCOM_PRIVACY_URL,
  VINDCOM_URL,
  navItems,
} from "./nav-items"

describe("community and contact links", () => {
  it("point at the Ellmgate repository, Discord invite and LinkedIn page", () => {
    expect(REPO_URL).toBe("https://github.com/VINDCOM-HQ/ellmgate")
    expect(DISCORD_URL).toBe("https://discord.gg/9K7QvUmAuP")
    expect(LINKEDIN_URL).toBe("https://www.linkedin.com/company/vindcom")
  })

  it("sends demo requests to the contact form", () => {
    expect(DEMO_URL).toBe(CONTACT_URL)
    expect(CONTACT_URL).toBe("https://vindcom.com/contact")
  })
})

describe("company links", () => {
  it("send the VINDCOM mark, security reports and the company privacy policy to vindcom.com", () => {
    expect(VINDCOM_URL).toBe("https://vindcom.com")
    expect(SECURITY_POLICY_URL).toBe("https://vindcom.com/security")
    expect(VINDCOM_PRIVACY_URL).toBe("https://vindcom.com/privacy")
  })
})

describe("internal links", () => {
  it("use the trailing-slash URLs the host serves, so no link costs a redirect", () => {
    const pagePaths = navItems.map((item) => item.href).filter((href) => !href.includes("#"))
    expect(pagePaths.length).toBeGreaterThan(0)
    pagePaths.forEach((href) => expect(href.endsWith("/")).toBe(true))
  })

  it("link deep documentation pages by their directory URL", () => {
    expect(DOCS_INSTALL_URL).toBe("https://docs.ellmgate.ai/platform/getting-started/")
    expect(DOCS_SECURITY_URL).toBe("https://docs.ellmgate.ai/platform/security-overview/")
    expect(DOCS_LICENSING_URL).toBe("https://docs.ellmgate.ai/platform/licensing-and-activation/")
  })
})
