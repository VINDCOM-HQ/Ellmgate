import { describe, it, expect } from "bun:test"
import {
  fleetHostnameFromIntegrationLabel,
  isIntegrationAgentType,
  isIntegrationServiceUser,
  INTEGRATION_AGENT_TYPE,
} from "./integration-service-user"

describe("integration-service-user", () => {
  it("detects integration service users by idp prefix", () => {
    expect(isIntegrationServiceUser({ idpUserId: "integration:abc" })).toBe(true)
    expect(isIntegrationServiceUser({ idpUserId: "oidc-subject" })).toBe(false)
  })

  it("detects integration agent type", () => {
    expect(isIntegrationAgentType(INTEGRATION_AGENT_TYPE)).toBe(true)
    expect(isIntegrationAgentType("cli")).toBe(false)
  })

  it("truncates fleet hostname to 255 chars", () => {
    const long = "a".repeat(300)
    expect(fleetHostnameFromIntegrationLabel(long)).toHaveLength(255)
  })
})
