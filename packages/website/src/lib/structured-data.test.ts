import { describe, expect, it } from "bun:test"
import { ELLMGATE_PRICING_FAQ } from "@vindcom/platform-core/pricing/ellmgate-pricing"
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE } from "@/data/site"
import {
  defaultStructuredData,
  faqPageJsonLd,
  homeStructuredData,
  serialiseJsonLd,
  softwareApplicationJsonLd,
  type JsonLd,
} from "./structured-data"

const LINE_SEPARATOR = String.fromCharCode(0x2028)

function graph(): readonly JsonLd[] {
  return homeStructuredData()["@graph"] as readonly JsonLd[]
}

describe("serialiseJsonLd", () => {
  it("cannot close the script element it is written into", () => {
    const value = { name: ["</script><script>alert(1)</script>&", LINE_SEPARATOR].join("") }
    const output = serialiseJsonLd(value)
    expect(output).not.toMatch(/[<>&]/)
    expect(output).not.toContain(LINE_SEPARATOR)
    expect(JSON.parse(output)).toEqual(value)
  })
})

describe("homeStructuredData", () => {
  it("describes the publisher, the website and the software in one graph", () => {
    const data = homeStructuredData()
    expect(data["@context"]).toBe("https://schema.org")
    expect(graph().map((node) => node["@type"])).toEqual(["Organization", "WebSite", "SoftwareApplication"])
    expect(JSON.parse(serialiseJsonLd(data))).toEqual(data)
  })

  it("names no people and claims no ratings or reviews", () => {
    const serialised = serialiseJsonLd(homeStructuredData())
    expect(serialised).not.toContain("Person")
    expect(serialised).not.toContain("aggregateRating")
    expect(serialised).not.toContain("review")
  })

  it("offers only the free Community Edition, the one price the pricing data states", () => {
    const software = softwareApplicationJsonLd()
    expect(software.offers).toEqual({
      "@type": "Offer",
      name: "Community Edition",
      price: "0",
      priceCurrency: "USD",
      url: "https://ellmgate.ai/pricing/",
    })
    expect(software.url).toBe("https://ellmgate.ai/")
  })

  it("is only added to the home page by default", () => {
    expect(defaultStructuredData("/")).toHaveLength(1)
    expect(defaultStructuredData("/pricing/")).toEqual([])
  })
})

describe("faqPageJsonLd", () => {
  it("repeats the visible pricing FAQ question for question", () => {
    const faq = faqPageJsonLd(ELLMGATE_PRICING_FAQ, "/pricing/")
    const questions = faq.mainEntity as readonly JsonLd[]
    expect(faq["@type"]).toBe("FAQPage")
    expect(faq.url).toBe("https://ellmgate.ai/pricing/")
    expect(questions.map((question) => question.name)).toEqual(ELLMGATE_PRICING_FAQ.map((entry) => entry.question))
    expect(questions.map((question) => (question.acceptedAnswer as JsonLd).text)).toEqual(
      ELLMGATE_PRICING_FAQ.map((entry) => entry.answer),
    )
  })
})

describe("default page metadata", () => {
  it("fits search result limits", () => {
    expect(DEFAULT_TITLE.length).toBeLessThanOrEqual(60)
    expect(DEFAULT_DESCRIPTION.length).toBeGreaterThanOrEqual(120)
    expect(DEFAULT_DESCRIPTION.length).toBeLessThanOrEqual(160)
  })

  it("states the canonical product model", () => {
    expect(DEFAULT_DESCRIPTION).toContain("Fair-code")
    expect(DEFAULT_DESCRIPTION).toContain("self-hosted")
    expect(DEFAULT_DESCRIPTION).toContain("single-tenant")
  })
})
