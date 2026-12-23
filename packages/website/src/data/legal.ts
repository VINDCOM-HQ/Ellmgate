import { CONTACT_EMAIL, SECURITY_POLICY_URL, VINDCOM_PRIVACY_URL } from "@/data/nav-items"

export interface LegalSection {
  readonly id: string
  readonly title: string
}

export interface LegalEntity {
  readonly name: string
  readonly governingState: string
  readonly country: string
}

export const LEGAL_ENTITY: LegalEntity = {
  name: "VINDCOM",
  governingState: "New South Wales",
  country: "Australia",
}

export const PRIVACY_EMAIL = CONTACT_EMAIL
export const LEGAL_EMAIL = CONTACT_EMAIL

export const PRIVACY_VERSION = "1.3"
export const PRIVACY_LAST_UPDATED = "24 December 2026"
export const TERMS_VERSION = "1.2"
export const TERMS_LAST_UPDATED = "3 December 2026"

export const ENTERPRISE_DOWNLOADS_URL = "https://catalog.ellmgate.ai/access"
export const COMPANY_PRIVACY_URL = VINDCOM_PRIVACY_URL
export const SECURITY_DISCLOSURE_POLICY_URL = SECURITY_POLICY_URL

export const OAIC = {
  name: "Office of the Australian Information Commissioner",
  url: "https://www.oaic.gov.au",
  complaintsUrl: "https://www.oaic.gov.au/privacy/privacy-complaints",
  phone: "1300 363 992",
} as const

export const ICO = {
  name: "Information Commissioner's Office",
  complaintsUrl: "https://ico.org.uk/make-a-complaint/",
} as const

export const CLOUDFLARE_PRIVACY_URL = "https://www.cloudflare.com/privacypolicy/"

export const GITHUB_PRIVACY_URL =
  "https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement"
