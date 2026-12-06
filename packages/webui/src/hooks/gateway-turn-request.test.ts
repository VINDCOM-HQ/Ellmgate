import { describe, expect, it } from "bun:test"
import { TurnRequest } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { buildTurnRequest } from "./gateway-turn-request"

describe("buildTurnRequest", () => {
  it("sends only the new user turn because the gateway holds the session history", () => {
    const body = buildTurnRequest({ modelId: "gpt-test", text: "next question" })
    expect(body.messages).toEqual([{ role: "user", content: "next question" }])
    expect(body.model).toBe("gpt-test")
    expect(Object.hasOwn(body, "sessionId")).toBe(false)
    expect(Object.hasOwn(body, "session_id")).toBe(false)
  })

  it("never carries a client system, assistant or tool message", () => {
    const body = buildTurnRequest({
      modelId: "gpt-test",
      text: "hello",
      agent: "reviewer",
      extras: { system: "  be terse  ", skill_names: ["s"], mcp_names: ["m"], declarative_plugin_names: ["p"] },
    })
    expect(body.messages.map((message) => message.role)).toEqual(["user"])
    expect(body.systemOverride).toBe("be terse")
    expect(body.personaName).toBe("reviewer")
    expect(body.skillNames).toEqual(["s"])
    expect(body.mcpNames).toEqual(["m"])
    expect(body.declarativePluginNames).toEqual(["p"])
    expect(body.tools).toBeUndefined()
    expect(body.toolChoice).toBeUndefined()
  })

  it("omits empty optional fields and keeps attachments", () => {
    const body = buildTurnRequest({
      modelId: "gpt-test",
      text: "",
      agent: "",
      extras: { system: "   ", skill_names: [], tool_preferences: {} },
      attachments: [{ filename: "a.png", mimeType: "image/png", dataBase64: "AA==" }],
      reasoningEffort: "high",
    })
    expect(body.messages).toEqual([{ role: "user", content: "" }])
    expect(body.attachments).toHaveLength(1)
    expect(body.reasoningEffort).toBe("high")
    for (const key of ["personaName", "systemOverride", "skillNames", "toolPreferences"]) {
      expect(Object.hasOwn(body, key)).toBe(false)
    }
  })

  it("produces a body the gateway turn schema accepts", () => {
    const body = buildTurnRequest({
      modelId: "gpt-test",
      text: "hi",
      extras: { tool_preferences: { web: true } },
    })
    expect(TurnRequest.safeParse(body).success).toBe(true)
  })
})
