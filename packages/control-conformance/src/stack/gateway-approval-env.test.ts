import { describe, expect, it } from "bun:test"
import { GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS, consoleEnv, gatewayEnv } from "./launch"
import { freshState } from "./state"

const cell = {
  id: "community",
  description: "Community",
  gateway: { manifest: "packages/gateway/Cargo.toml", bin: "ellmgate-gateway" },
  licence: "community" as const,
  entitlement: false,
  sources: ["packages/gateway/**"],
  engine: { manifest: "packages/ellmgate-engine/Cargo.toml", bin: "ellmgate-engine", features: [] },
}

it("uses explicit development transport for the isolated local fixtures", () => {
  const state = freshState({})
  expect(consoleEnv(state)).toMatchObject({ ELLMGATE_ENV: "development", ELLMGATE_ALLOW_LOCAL_HTTP: "true" })
  expect(gatewayEnv(state, cell, {}).ELLMGATE_ENV).toBe("development")
})

describe("the conformance gateway's tool approval timeout", () => {
  it("is short enough for a timeout case to finish inside the WebUI turn wait", () => {
    const env = gatewayEnv(freshState({}), cell, {})
    expect(env["GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS"]).toBe(String(GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS))
    expect(GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS).toBeGreaterThanOrEqual(5)
    expect(GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS).toBeLessThan(60)
  })
})
