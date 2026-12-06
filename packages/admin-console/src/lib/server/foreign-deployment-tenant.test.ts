import { describe, expect, test } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import {
  FOREIGN_DEPLOYMENT_TENANT,
  FOREIGN_DEPLOYMENT_TENANT_MESSAGE,
  foreignDeploymentTenant,
} from "./foreign-deployment-tenant"

describe("foreign deployment tenant refusal", () => {
  test("is a 403 with its own code and a sentence, never the code as its message", () => {
    const refusal = foreignDeploymentTenant()
    expect(refusal).toBeInstanceOf(ApiError)
    expect(refusal.status).toBe(403)
    expect(refusal.code).toBe(FOREIGN_DEPLOYMENT_TENANT)
    expect(refusal.message).toBe(FOREIGN_DEPLOYMENT_TENANT_MESSAGE)
    expect(refusal.message).not.toBe(refusal.code)
  })
})
