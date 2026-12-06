import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { gatewayStoreRefusal } from "./gateway-store-refusal"

function shape(error: ApiError) {
  return { status: error.status, code: error.code, details: error.details }
}

describe("gatewayStoreRefusal", () => {
  it("answers input refusals as invalid_request with the field that was wrong", () => {
    expect(shape(gatewayStoreRefusal("invalid_integration_access_key"))).toEqual({
      status: 400,
      code: "invalid_request",
      details: { issues: [{ path: "integrationAccessKeyId", message: "Unknown integration access key" }] },
    })
    expect(shape(gatewayStoreRefusal("invalid_limits")).details).toEqual({
      issues: [{ path: "", message: "Set at least one limit, each a positive integer" }],
    })
    expect(gatewayStoreRefusal("malformed_capability").code).toBe("invalid_request")
    expect(gatewayStoreRefusal("invalid_capability_kind").code).toBe("invalid_request")
    expect(gatewayStoreRefusal("missing_integration_access_key").code).toBe("invalid_request")
    expect(gatewayStoreRefusal("invalid_policy_id").code).toBe("invalid_request")
    expect(gatewayStoreRefusal("invalid_entry_id").details).toEqual({
      issues: [{ path: "id", message: "Must be a UUID" }],
    })
  })

  it("answers a missing entry as 404, a rejected authority as 403 and a store failure as 5xx", () => {
    expect(shape(gatewayStoreRefusal("not_found"))).toMatchObject({ status: 404, code: "not_found" })
    expect(shape(gatewayStoreRefusal("client_authority_rejected"))).toMatchObject({ status: 403, code: "forbidden" })
    expect(shape(gatewayStoreRefusal("missing_trusted_tenant"))).toMatchObject({
      status: 503,
      code: "service_unavailable",
    })
    expect(gatewayStoreRefusal("query_failed").status).toBe(500)
    expect(gatewayStoreRefusal("write_failed").status).toBe(500)
  })
})
