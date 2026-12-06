import { ELLMGATE_CONTACT_URL } from "@vindcom/platform-core/pricing/ellmgate-pricing"

export interface NavItem {
  readonly label: string
  readonly href: string
}

export const DOCS_URL = "https://docs.ellmgate.ai"
export const DOCS_INSTALL_URL = `${DOCS_URL}/platform/getting-started/`
export const DOCS_SECURITY_URL = `${DOCS_URL}/platform/security-overview/`
export const DOCS_LICENSING_URL = `${DOCS_URL}/platform/licensing-and-activation/`
export const REPO_SLUG = "VINDCOM-HQ/ellmgate"
export const REPO_URL = `https://github.com/${REPO_SLUG}`
export const LICENCE_URL = `${REPO_URL}/blob/main/licence.md`
export const DISCORD_URL = "https://discord.gg/9K7QvUmAuP"
export const LINKEDIN_URL = "https://www.linkedin.com/company/vindcom"
export const CONTACT_EMAIL = "support@vindcom.com.au"
export const CONTACT_URL = ELLMGATE_CONTACT_URL
export const DEMO_URL = CONTACT_URL
export const VINDCOM_URL = "https://vindcom.com"
export const SECURITY_POLICY_URL = `${VINDCOM_URL}/security`
export const VINDCOM_PRIVACY_URL = `${VINDCOM_URL}/privacy`

export const navItems: readonly NavItem[] = [
  { label: "Console", href: "/#console" },
  { label: "Demo", href: "/#demo" },
  { label: "Features", href: "/#features" },
  { label: "Security", href: "/#security" },
  { label: "How it works", href: "/#architecture" },
  { label: "Pricing", href: "/pricing/" },
] as const
