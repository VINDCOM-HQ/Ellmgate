import { describe, expect, it } from "bun:test"
import { GATEWAY_OPS_DANGEROUS_FIXTURE } from "./gateway-ops-display"
import {
  GATEWAY_OPS_FILTERS_DEFERRED,
  GATEWAY_OPS_FILTERS_IMPLEMENTED,
  GATEWAY_OPS_FORBIDDEN_QUERY_KEYS,
  buildGatewayOpsClearFiltersHref,
  buildGatewayOpsFilterOptions,
  buildGatewayOpsRemoveFilterHref,
  gatewayOpsFilteredEmptyDetail,
  isUnsafeGatewayOpsFingerprintFilterValue,
  parseGatewayOpsAppliedFilters,
  stripGatewayOpsForbiddenQueryParams,
} from "./gateway-ops-filters"

describe("gateway-ops-filters", () => {
  it("marks safe aggregate filters implemented and defers unsafe dimensions", () => {
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED]).toEqual([
      "from",
      "to",
      "sourceSurface",
      "provider",
      "model",
      "outcome",
      "errorClass",
      "integrationKeyFingerprint",
      "includeRedactedCounts",
    ])
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("failoverUsed")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("cacheStatus")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("coverageStatus")
    expect(GATEWAY_OPS_FILTERS_DEFERRED).toContain("multiSelect")
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED]).not.toContain("tenantId")
    expect([...GATEWAY_OPS_FILTERS_IMPLEMENTED]).not.toContain("failoverUsed")
    expect(GATEWAY_OPS_FORBIDDEN_QUERY_KEYS).toContain("tenantId")
    expect(GATEWAY_OPS_FORBIDDEN_QUERY_KEYS).toContain("integrationKey")
  })

  it("parses applied single-select filters and builds clear/remove hrefs without forbidden keys", () => {
    const url = new URL(
      "http://localhost/gateway-ops?from=2026-07-01&provider=openai&outcome=ok&includeRedactedCounts=true&tenantId=evil",
    )
    const applied = parseGatewayOpsAppliedFilters(url)
    expect(applied.map((item) => item.key)).toEqual(["from", "provider", "outcome", "includeRedactedCounts"])
    expect(applied.find((item) => item.key === "includeRedactedCounts")?.label).toContain("on")
    expect(buildGatewayOpsClearFiltersHref()).toBe("/gateway-ops")
    expect(buildGatewayOpsRemoveFilterHref(url, "provider")).toBe(
      "/gateway-ops?from=2026-07-01&outcome=ok&includeRedactedCounts=true",
    )
    expect(buildGatewayOpsRemoveFilterHref(url, "provider")).not.toContain("tenantId=")
    expect(stripGatewayOpsForbiddenQueryParams(url).searchParams.has("tenantId")).toBe(false)
  })

  it("round-trips combined filters and ignores unknown query keys in applied chips", () => {
    const url = new URL(
      "http://localhost/gateway-ops?from=2026-07-01T00:00:00.000Z&to=2026-07-26&sourceSurface=gateway_chat&provider=openai&model=gpt-test&outcome=ok&errorClass=rate_limited&integrationKeyFingerprint=fp_safe_ref_only&includeRedactedCounts=1&unknownFutureFilter=x&failoverUsed=true",
    )
    const applied = parseGatewayOpsAppliedFilters(url)
    expect(applied.map((item) => item.key)).toEqual([
      "from",
      "to",
      "sourceSurface",
      "provider",
      "model",
      "outcome",
      "errorClass",
      "integrationKeyFingerprint",
      "includeRedactedCounts",
    ])
    expect(applied.find((item) => item.key === "to")?.value).toBe("2026-07-26")
    expect(applied.map((item) => item.key)).not.toContain("failoverUsed")
    expect(applied.map((item) => item.key)).not.toContain("unknownFutureFilter")
  })

  it("builds no-leak filter options from tenant summary and contract enums", () => {
    const options = buildGatewayOpsFilterOptions({
      providerBreakdown: [
        { key: "openai", count: 2 },
        { key: GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey, count: 1 },
        { key: GATEWAY_OPS_DANGEROUS_FIXTURE.providerSecret, count: 1 },
      ],
      modelBreakdown: [{ key: "gpt-test", count: 3 }],
      integrationKeyFingerprintBreakdown: [
        { key: "fp_safe_ref_only", count: 3 },
        { key: GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey, count: 1 },
        { key: "igk_AnotherLiveFullIntegrationKeyZZZZ9999", count: 1 },
      ],
    })
    expect(options.provider).toEqual(["openai"])
    expect(options.model).toEqual(["gpt-test"])
    expect(options.integrationKeyFingerprint).toEqual(["fp_safe_ref_only"])
    expect(options.integrationKeyFingerprint).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
    expect(options.integrationKeyFingerprint.every((value) => !/^igk_/.test(value))).toBe(true)
    expect(options.integrationKeyFingerprint.every((value) => value !== "redacted")).toBe(true)
    expect(options.sourceSurface).toContain("gateway_chat")
    expect(options.outcome).toContain("ok")
    expect(options.errorClass).toContain("validation")
    expect(JSON.stringify(options)).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
    expect(JSON.stringify(options)).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.providerSecret)
    expect(JSON.stringify(options)).not.toMatch(/igk_[A-Za-z0-9]{20,}/)
  })

  it("drops unsafe fingerprint query values from applied filters instead of echoing secrets", () => {
    const url = new URL(
      `http://localhost/gateway-ops?integrationKeyFingerprint=${GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey}`,
    )
    const applied = parseGatewayOpsAppliedFilters(url)
    expect(applied).toEqual([])
    expect(isUnsafeGatewayOpsFingerprintFilterValue(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)).toBe(true)
    expect(isUnsafeGatewayOpsFingerprintFilterValue(`sk-${"x".repeat(20)}`)).toBe(true)
    expect(isUnsafeGatewayOpsFingerprintFilterValue(`Bearer ${"a".repeat(24)}`)).toBe(true)
    expect(isUnsafeGatewayOpsFingerprintFilterValue("a".repeat(129))).toBe(true)
    expect(isUnsafeGatewayOpsFingerprintFilterValue("fp_safe_ref_only")).toBe(false)
    expect(JSON.stringify(applied)).not.toContain("igk_")
    expect(JSON.stringify(applied)).not.toContain(GATEWAY_OPS_DANGEROUS_FIXTURE.fullIntegrationKey)
  })

  it("distinguishes filtered empty copy", () => {
    expect(gatewayOpsFilteredEmptyDetail(true)).toContain("current filters")
    expect(gatewayOpsFilteredEmptyDetail(false)).toContain("date range")
  })
})
