import { describe, expect, it } from "bun:test"
import { consoleExchangeClientIds } from "./token-exchange-clients"

const GOOGLE = {
  enabled: true,
  provider: "google",
  adminClientId: "admin-app",
  agentClientIds: ["agent-app"],
  webuiClientId: "webui-app",
  additionalAudiences: [],
}

describe("consoleExchangeClientIds", () => {
  it("lists the agent clients and the WebUI's own client for a provider that exchanges at the console", () => {
    expect(consoleExchangeClientIds(GOOGLE)).toEqual(["agent-app", "webui-app"])
  })

  it("leaves out a missing or shared WebUI client id", () => {
    expect(consoleExchangeClientIds({ ...GOOGLE, webuiClientId: null })).toEqual(["agent-app"])
    expect(consoleExchangeClientIds({ ...GOOGLE, webuiClientId: "Agent-App" })).toEqual(["agent-app"])
    expect(consoleExchangeClientIds({ ...GOOGLE, webuiClientId: "ellmgate-webui" })).toEqual(["agent-app"])
  })

  it("lists nothing for providers whose tokens the gateway verifies itself, or without a provider", () => {
    expect(consoleExchangeClientIds({ ...GOOGLE, provider: "entra" })).toEqual([])
    expect(consoleExchangeClientIds(null)).toEqual([])
  })
})
