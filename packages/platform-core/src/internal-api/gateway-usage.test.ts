import { describe, expect, it } from "bun:test"
import { GatewayUsageApi } from "./gateway-usage"

const record = {
  modelId: "gpt-5",
  providerId: "openai",
  inputTokens: 120,
  outputTokens: 40,
}

describe("GatewayUsageApi.UsageRecordRequest personaName", () => {
  it("accepts a record without a persona", () => {
    const parsed = GatewayUsageApi.UsageRecordRequest.parse(record)
    expect(parsed.personaName).toBeUndefined()
  })

  it("carries a persona name that follows the persona name rules", () => {
    for (const name of ["build", "code-review", "a", "9-lives", "p".repeat(128)]) {
      expect(GatewayUsageApi.UsageRecordRequest.parse({ ...record, personaName: name }).personaName).toBe(name)
    }
  })

  it("refuses a persona name outside the persona name rules", () => {
    for (const name of ["", " build", "Build", "-build", "build_agent", "build agent", "p".repeat(129), "build\n"]) {
      expect(GatewayUsageApi.UsageRecordRequest.safeParse({ ...record, personaName: name }).success).toBe(false)
    }
  })

  it("refuses a null persona name, since the gateway leaves an unknown one out", () => {
    expect(GatewayUsageApi.UsageRecordRequest.safeParse({ ...record, personaName: null }).success).toBe(false)
  })
})
