import { describe, expect, it } from "bun:test"
import { parseAssignmentKeysFromEnvText } from "../src/lib/server/env-dotenv-assignment-keys"

describe("parseAssignmentKeysFromEnvText", () => {
  it("collects active keys and skips comments", () => {
    const keys = parseAssignmentKeysFromEnvText(`
#SSO_TENANT_ID=x
SSO_TENANT_ID=11111111-2222-4333-8444-555555555555
##DOUBLE=hash
SSO_DISCOVERY_URL=https://example.com
`)
    expect(keys.has("SSO_TENANT_ID")).toBe(true)
    expect(keys.has("SSO_DISCOVERY_URL")).toBe(true)
    expect(keys.has("DOUBLE")).toBe(false)
    expect(keys.has("hash")).toBe(false)
  })

  it("accepts export prefix", () => {
    const keys = parseAssignmentKeysFromEnvText("export FOO=bar")
    expect(keys.has("FOO")).toBe(true)
  })
})
