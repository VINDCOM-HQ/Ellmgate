import { describe, it, expect } from "bun:test"
import { COMMUNITY_TOKEN_AUDIENCE, CommunityClient } from "./community-clients"

describe("CommunityClient", () => {
  it("validates known client ids", () => {
    expect(CommunityClient.isValid("ellmgate-webui")).toBe(true)
    expect(CommunityClient.isValid("ellmgate-tui")).toBe(true)
    expect(CommunityClient.isValid("ellmgate-desktop")).toBe(true)
  })

  it("rejects unknown client ids", () => {
    expect(CommunityClient.isValid("ellmgate-evil")).toBe(false)
    expect(CommunityClient.isValid("webui")).toBe(false)
    expect(CommunityClient.isValid("")).toBe(false)
  })

  it("maps each client id to its existing agent type", () => {
    expect(CommunityClient.agentType("ellmgate-webui")).toBe("webui")
    expect(CommunityClient.agentType("ellmgate-tui")).toBe("tui")
    expect(CommunityClient.agentType("ellmgate-desktop")).toBe("desktop")
  })

  it("exposes the canonical gateway audience", () => {
    expect(COMMUNITY_TOKEN_AUDIENCE).toBe("ellmgate-gateway")
  })

  it("lists every registered client id", () => {
    expect([...CommunityClient.ALL].sort()).toEqual([
      "ellmgate-desktop",
      "ellmgate-tui",
      "ellmgate-vscode",
      "ellmgate-webui",
    ])
  })
})
