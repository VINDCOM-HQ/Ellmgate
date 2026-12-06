import { describe, expect, it } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  ELLMGATE_COMMUNITY_BASELINE,
  ELLMGATE_COMMUNITY_COLUMN_NOTES,
  ELLMGATE_CONTACT_URL,
  ELLMGATE_ENTERPRISE_BANDS,
  ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL,
  ELLMGATE_PRICING_EDITIONS,
  ELLMGATE_PRICING_FAQ,
  ELLMGATE_PRICING_FOOTNOTE,
  ELLMGATE_PRICING_TAGLINE,
  MONTHS_PER_YEAR,
  communityColumnNote,
  formatBandAnnualPrice,
  formatBandMonthlyPrice,
  formatEnterprisePlatformSummary,
  isFeatureIncludedInPricingColumn,
  resolveEnterpriseBandForEmployees,
} from "./ellmgate-pricing"

describe("ellmgate-pricing", () => {
  it("includes community features in every pricing column", () => {
    expect(isFeatureIncludedInPricingColumn("community", "community")).toBe(true)
    expect(isFeatureIncludedInPricingColumn("community", "enterprise")).toBe(true)
  })

  it("limits enterprise features to the enterprise column", () => {
    expect(isFeatureIncludedInPricingColumn("enterprise", "community")).toBe(false)
    expect(isFeatureIncludedInPricingColumn("enterprise", "enterprise")).toBe(true)
  })

  it("defines exactly the community and enterprise editions", () => {
    expect(ELLMGATE_PRICING_EDITIONS.map((edition) => edition.id)).toEqual(["community", "enterprise"])
  })

  it("presents Enterprise as launching soon with no published price", () => {
    const enterprise = ELLMGATE_PRICING_EDITIONS.find((edition) => edition.id === "enterprise")
    expect(enterprise?.priceLabel).toBe("Launching soon")
    expect(enterprise?.priceDetail).toBe("Pricing will be announced at launch")
    const copy = [
      enterprise?.priceLabel,
      enterprise?.priceDetail,
      enterprise?.summary,
      ...(enterprise?.highlights ?? []),
    ]
    expect(copy.join(" ")).not.toMatch(/\$\d/)
  })

  it("keeps prices out of the public tagline, footnote and FAQ", () => {
    const copy = [
      ELLMGATE_PRICING_TAGLINE,
      ELLMGATE_PRICING_FOOTNOTE,
      ...ELLMGATE_PRICING_FAQ.map((entry) => entry.answer),
    ]
    expect(copy.join(" ")).not.toMatch(/\$\d|per year|billed annually/i)
    expect(ELLMGATE_PRICING_FAQ.map((entry) => entry.question)).not.toContain("Which Enterprise band applies to us?")
  })

  it("answers when Enterprise is available", () => {
    const availability = ELLMGATE_PRICING_FAQ.find((entry) => entry.question === "When is Enterprise available?")
    expect(availability?.answer).toContain("launching soon")
  })

  it("keeps the draft entry-band summary for when pricing is announced", () => {
    expect(formatEnterprisePlatformSummary()).toContain("$2,500/year")
  })

  it("defines the five enterprise organisation-size bands", () => {
    expect(ELLMGATE_ENTERPRISE_BANDS.map((band) => band.annualUsd)).toEqual([2_500, 7_500, 20_000, 40_000, null])
    expect(ELLMGATE_ENTERPRISE_BANDS.map((band) => band.employeeLabel)).toEqual([
      "1–10 employees",
      "11–50 employees",
      "51–200 employees",
      "201–500 employees",
      "501+ employees",
    ])
  })

  it("formats annual and monthly-equivalent band prices", () => {
    const expected: ReadonlyArray<{ annual: string; monthly: string }> = [
      { annual: "$2,500/year", monthly: "$208.33/month" },
      { annual: "$7,500/year", monthly: "$625.00/month" },
      { annual: "$20,000/year", monthly: "$1,666.67/month" },
      { annual: "$40,000/year", monthly: "$3,333.33/month" },
      { annual: ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL, monthly: ELLMGATE_ENTERPRISE_CONTACT_SALES_LABEL },
    ]

    expect(ELLMGATE_ENTERPRISE_BANDS.map((band) => formatBandAnnualPrice(band))).toEqual(
      expected.map((entry) => entry.annual),
    )
    expect(ELLMGATE_ENTERPRISE_BANDS.map((band) => formatBandMonthlyPrice(band))).toEqual(
      expected.map((entry) => entry.monthly),
    )
  })

  it("keeps the monthly equivalent at one twelfth of the annual fee", () => {
    for (const band of ELLMGATE_ENTERPRISE_BANDS) {
      if (band.annualUsd === null) continue
      const monthly = band.annualUsd / MONTHS_PER_YEAR
      expect(formatBandMonthlyPrice(band)).toBe(
        `$${monthly.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/month`,
      )
    }
  })

  it("resolves the band for an employee count", () => {
    expect(resolveEnterpriseBandForEmployees(1).id).toBe("1-10")
    expect(resolveEnterpriseBandForEmployees(10).id).toBe("1-10")
    expect(resolveEnterpriseBandForEmployees(11).id).toBe("11-50")
    expect(resolveEnterpriseBandForEmployees(200).id).toBe("51-200")
    expect(resolveEnterpriseBandForEmployees(201).id).toBe("201-500")
    expect(resolveEnterpriseBandForEmployees(5_000).id).toBe("501-plus")
  })

  it("highlights the HiveMind Wiki on the enterprise edition as coming soon", () => {
    const enterprise = ELLMGATE_PRICING_EDITIONS.find((edition) => edition.id === "enterprise")
    expect(enterprise?.highlights).toContain("HiveMind Wiki (coming soon)")
  })

  it("describes the HiveMind Wiki as a coming Enterprise capability in the pricing FAQ", () => {
    const hiveMindFaq = ELLMGATE_PRICING_FAQ.find((entry) => entry.question === "What is the HiveMind Wiki?")
    expect(hiveMindFaq?.answer).toContain("coming soon")
    expect(hiveMindFaq?.answer).toContain("its own database")
  })

  it("sends Enterprise interest to the VINDCOM contact form, not an email address", () => {
    const enterprise = ELLMGATE_PRICING_EDITIONS.find((edition) => edition.id === "enterprise")
    expect(ELLMGATE_CONTACT_URL).toBe("https://vindcom.com/contact")
    expect(enterprise?.ctaHref).toBe(ELLMGATE_CONTACT_URL)
    const launchFaq = ELLMGATE_PRICING_FAQ.find((entry) => entry.question === "When is Enterprise available?")
    expect(launchFaq?.answer).toContain(ELLMGATE_CONTACT_URL)
    expect(launchFaq?.answer).not.toContain("@")
  })

  it("states the single-tenant model and never offers multi-customer hosting", () => {
    const answers = ELLMGATE_PRICING_FAQ.map((entry) => entry.answer).join(" ")
    expect(answers).toContain("single-tenant")
    expect(answers).not.toMatch(/multi-tenant|multiple customers in one deployment/i)
  })

  it("never mentions the activation server in public pricing copy", () => {
    const community = ELLMGATE_PRICING_EDITIONS.find((edition) => edition.id === "community")
    const copy = [...(community?.highlights ?? []), ...ELLMGATE_PRICING_FAQ.map((entry) => entry.answer)].join(" ")
    expect(copy).not.toMatch(/activation server/i)
  })

  it("lists the always-on Community baseline for the comparison table", () => {
    const labels = ELLMGATE_COMMUNITY_BASELINE.map((entry) => entry.label)
    expect(labels).toContain("Gateway with quotas and budgets")
    expect(labels).toContain("Audit event recording")
    expect(labels).toContain("Device enrolment and signed configuration")
    expect(new Set(labels).size).toBe(labels.length)
  })

  it("states that every edition records audit events into the hash-chained trail for at least 365 days", () => {
    const audit = ELLMGATE_COMMUNITY_BASELINE.find((entry) => entry.label === "Audit event recording")
    expect(audit?.description).toContain("hash-chained")
    expect(audit?.description).toContain("365 days")
    expect(audit?.description).toMatch(/sign-ins/i)
    expect(audit?.description).toMatch(/tool calls/i)
  })

  it("lists local diagnostic logs as a Community capability", () => {
    const logs = ELLMGATE_COMMUNITY_BASELINE.find((entry) => entry.label === "Local diagnostic logs")
    expect(logs?.description).toContain("each device")
  })

  it("shows what Community has in the comparison rows that Enterprise extends", () => {
    expect(communityColumnNote("observabilityLogs")).toBe("Local diagnostic logs on each device")
    expect(communityColumnNote("auditTrail")).toBe("Audit Log page")
    expect(communityColumnNote("auditExport")).toBe("Console audit trail")
    expect(communityColumnNote("oidcSso")).toBeNull()
  })

  it("keeps Community column notes on Enterprise catalogue rows only", () => {
    for (const key of Object.keys(ELLMGATE_COMMUNITY_COLUMN_NOTES)) {
      const entry = License.FEATURE_CATALOG.find((item) => item.key === key)
      expect(entry?.minTier).toBe("enterprise")
    }
  })

  it("names the Enterprise OS log and centralised log collection without claiming central log levels", () => {
    const enterprise = ELLMGATE_PRICING_EDITIONS.find((edition) => edition.id === "enterprise")
    const highlights = (enterprise?.highlights ?? []).join(" ")
    expect(highlights).toContain("OS log")
    expect(highlights).toContain("Centralised operational logs")
    const answer = ELLMGATE_PRICING_FAQ.find(
      (entry) => entry.question === "What does each edition record for audit and logs?",
    )
    expect(answer?.answer).toContain("Windows Event Log")
    expect(answer?.answer).toContain("365 days")
    const copy = [
      ...ELLMGATE_PRICING_EDITIONS.flatMap((edition) => [edition.summary, ...edition.highlights]),
      ...ELLMGATE_COMMUNITY_BASELINE.map((entry) => entry.description),
      ...ELLMGATE_PRICING_FAQ.map((entry) => entry.answer),
    ].join(" ")
    expect(copy).not.toMatch(/log levels?/i)
  })
})
