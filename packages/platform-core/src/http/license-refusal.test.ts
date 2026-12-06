import { describe, expect, it } from "bun:test"
import { ApiError } from "./api-error"
import { LICENSE_REQUIRED, licenseFeatureDetails, licenseFeatureRequired } from "./license-refusal"

describe("licenseFeatureRequired", () => {
  it("builds a 403 license_required refusal naming the missing feature", () => {
    const error = licenseFeatureRequired("Shadow AI requires an Enterprise license.", "shadowAi")
    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(403)
    expect(error.code).toBe(LICENSE_REQUIRED)
    expect(error.message).toBe("Shadow AI requires an Enterprise license.")
    expect(error.details).toEqual({ requirement: "feature", feature: "shadowAi" })
  })

  it("exposes the details shape for refusals built outside ApiError", () => {
    expect(licenseFeatureDetails("auditTrail")).toEqual({ requirement: "feature", feature: "auditTrail" })
  })
})
