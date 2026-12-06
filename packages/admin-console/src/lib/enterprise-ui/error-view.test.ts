import { describe, expect, it } from "bun:test"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { ENTERPRISE_EDITION_MESSAGE, LICENSE_REQUIRED_CODE } from "./edition-copy.ts"
import { DEFAULT_ENTERPRISE_FEATURE_LABEL, enterpriseErrorView, licenceAccessFromMessage } from "./error-view.ts"

const label = DEFAULT_ENTERPRISE_FEATURE_LABEL

describe("enterpriseErrorView", () => {
  it("shows the edition card for a licence refusal whose requirement is the Enterprise edition", () => {
    expect(
      enterpriseErrorView(403, {
        message: ENTERPRISE_EDITION_MESSAGE,
        code: LICENSE_REQUIRED_CODE,
        requirement: "edition",
      }),
    ).toEqual({ kind: "edition", featureLabel: label })
  })

  it("never reads a licence code without a known requirement as either card", () => {
    expect(enterpriseErrorView(403, { message: "x", code: LICENSE_REQUIRED_CODE })).toBeNull()
    expect(enterpriseErrorView(403, { message: "x", code: LICENSE_REQUIRED_CODE, requirement: "other" })).toBeNull()
  })

  it("no longer recognises the retired edition and feature codes", () => {
    expect(enterpriseErrorView(403, { message: "x", code: "enterprise_edition_required" })).toBeNull()
    expect(
      enterpriseErrorView(403, { message: "x", code: "license_feature_required", access: "unavailable" }),
    ).toBeNull()
  })

  it("shows the licence card with the reported access for the licence code", () => {
    expect(
      enterpriseErrorView(403, {
        message: "x",
        code: LICENSE_REQUIRED_CODE,
        requirement: "feature",
        access: "unavailable",
      }),
    ).toEqual({ kind: "licence", access: "unavailable", featureLabel: label })
  })

  it("falls back to Enterprise licence access when the licence code carries no valid access", () => {
    expect(
      enterpriseErrorView(403, { message: "x", code: LICENSE_REQUIRED_CODE, requirement: "feature", access: "bogus" }),
    ).toEqual({
      kind: "licence",
      access: "needs_enterprise",
      featureLabel: label,
    })
  })

  it("recognises a licence 403 that carries only the licence message", () => {
    const message = featureAccessMessage("needs_community") ?? ""
    expect(enterpriseErrorView(403, { message })).toEqual({
      kind: "licence",
      access: "needs_community",
      featureLabel: label,
    })
  })

  it("names the page's feature when the gate supplies a label", () => {
    expect(
      enterpriseErrorView(403, {
        message: "x",
        code: LICENSE_REQUIRED_CODE,
        requirement: "edition",
        featureLabel: "Service Logs",
      }),
    ).toEqual({ kind: "edition", featureLabel: "Service Logs" })
    expect(
      enterpriseErrorView(403, {
        message: "x",
        code: LICENSE_REQUIRED_CODE,
        requirement: "feature",
        access: "needs_enterprise",
        featureLabel: "Alerts",
      }),
    ).toEqual({ kind: "licence", access: "needs_enterprise", featureLabel: "Alerts" })
  })

  it("falls back to the generic label for a missing or malformed label", () => {
    const view = enterpriseErrorView(403, {
      message: "x",
      code: LICENSE_REQUIRED_CODE,
      requirement: "edition",
      featureLabel: 42,
    })
    expect(view).toEqual({ kind: "edition", featureLabel: label })
    const long = enterpriseErrorView(403, {
      message: "x",
      code: LICENSE_REQUIRED_CODE,
      requirement: "edition",
      featureLabel: "x".repeat(200),
    })
    expect(long).toEqual({ kind: "edition", featureLabel: label })
  })

  it("leaves every other error to the default error page", () => {
    expect(enterpriseErrorView(403, { message: "Forbidden" })).toBeNull()
    expect(enterpriseErrorView(404, { message: featureAccessMessage("needs_enterprise") ?? "" })).toBeNull()
    expect(enterpriseErrorView(500, null)).toBeNull()
  })
})

describe("licenceAccessFromMessage", () => {
  it("maps each licence refusal message back to its access state", () => {
    for (const access of ["needs_community", "needs_enterprise", "unavailable"] as const) {
      expect(licenceAccessFromMessage(featureAccessMessage(access) ?? "")).toBe(access)
    }
    expect(licenceAccessFromMessage("Forbidden")).toBeNull()
  })
})
