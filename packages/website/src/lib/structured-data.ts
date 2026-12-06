import type { PricingFaqEntry } from "@vindcom/platform-core/pricing/ellmgate-pricing"
import { DEFAULT_DESCRIPTION, SITE_NAME, SITE_URL } from "@/data/site"
import { DOCS_URL, LICENCE_URL, LINKEDIN_URL, VINDCOM_URL } from "@/data/nav-items"
import { LEGAL_ENTITY } from "@/data/legal"

export type JsonLd = Readonly<Record<string, unknown>>

const SCHEMA_CONTEXT = "https://schema.org"
const HOME_URL = `${SITE_URL}/`
const PUBLISHER_ID = `${SITE_URL}/#publisher`
const WEBSITE_ID = `${SITE_URL}/#website`
const SOFTWARE_ID = `${SITE_URL}/#software`
const UNSAFE_SCRIPT_CHARACTERS = new RegExp(`[<>&${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, "g")

function escapeCharacter(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
}

export function serialiseJsonLd(value: JsonLd): string {
  return JSON.stringify(value).replace(UNSAFE_SCRIPT_CHARACTERS, escapeCharacter)
}

export function publisherJsonLd(): JsonLd {
  return {
    "@type": "Organization",
    "@id": PUBLISHER_ID,
    name: LEGAL_ENTITY.name,
    url: VINDCOM_URL,
    sameAs: [LINKEDIN_URL],
    address: { "@type": "PostalAddress", addressRegion: "NSW", addressCountry: "AU" },
  }
}

export function websiteJsonLd(): JsonLd {
  return {
    "@type": "WebSite",
    "@id": WEBSITE_ID,
    name: SITE_NAME,
    url: HOME_URL,
    inLanguage: "en-AU",
    publisher: { "@id": PUBLISHER_ID },
  }
}

export function softwareApplicationJsonLd(): JsonLd {
  return {
    "@type": "SoftwareApplication",
    "@id": SOFTWARE_ID,
    name: SITE_NAME,
    url: HOME_URL,
    description: DEFAULT_DESCRIPTION,
    applicationCategory: "BusinessApplication",
    operatingSystem: "Windows, macOS, Linux",
    license: LICENCE_URL,
    softwareHelp: { "@type": "CreativeWork", url: `${DOCS_URL}/` },
    publisher: { "@id": PUBLISHER_ID },
    offers: {
      "@type": "Offer",
      name: "Community Edition",
      price: "0",
      priceCurrency: "USD",
      url: `${SITE_URL}/pricing/`,
    },
  }
}

export function homeStructuredData(): JsonLd {
  return {
    "@context": SCHEMA_CONTEXT,
    "@graph": [publisherJsonLd(), websiteJsonLd(), softwareApplicationJsonLd()],
  }
}

export function faqPageJsonLd(entries: readonly PricingFaqEntry[], pagePath: string): JsonLd {
  return {
    "@context": SCHEMA_CONTEXT,
    "@type": "FAQPage",
    url: new URL(pagePath, SITE_URL).toString(),
    mainEntity: entries.map((entry) => ({
      "@type": "Question",
      name: entry.question,
      acceptedAnswer: { "@type": "Answer", text: entry.answer },
    })),
  }
}

export function defaultStructuredData(pathname: string): readonly JsonLd[] {
  return pathname === "/" ? [homeStructuredData()] : []
}
