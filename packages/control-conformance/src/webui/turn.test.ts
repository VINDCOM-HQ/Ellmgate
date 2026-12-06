import { describe, expect, it } from "bun:test"
import { HeaderCheck } from "../case/header-check"
import { sessionOutcome, turnBody } from "./turn"

describe("creating the WebUI session for a turn", () => {
  it("returns the new session id", () => {
    expect(sessionOutcome(201, { data: { id: "s-1" } }, null, HeaderCheck.NONE)).toEqual({ id: "s-1" })
  })

  it("reports a signed-out or disabled user's refusal as the turn's outcome", () => {
    expect(
      sessionOutcome(403, { error: { code: "user_disabled", message: "disabled" } }, "user_disabled", HeaderCheck.NONE),
    ).toEqual({
      refused: { status: 403, reply: "", toolCalls: [], errorCode: "user_disabled", headers: HeaderCheck.NONE },
    })
    expect(sessionOutcome(401, { error: { code: "invalid_token" } }, null, HeaderCheck.NONE)).toEqual({
      refused: { status: 401, reply: "", toolCalls: [], errorCode: "invalid_token", headers: HeaderCheck.NONE },
    })
  })

  it("still fails the case when the gateway breaks for any other reason", () => {
    expect(() => sessionOutcome(500, { error: { code: "internal_error" } }, null, HeaderCheck.NONE)).toThrow(
      "the gateway refused to create a WebUI session (500",
    )
  })
})

describe("the WebUI turn body", () => {
  const turn = {
    modelId: "conformance-primary",
    providerId: "openai-compatible",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 16,
  }

  it("names a persona, skills and declarative plugins only when the case sets them", () => {
    expect(turnBody(turn)).toEqual({
      model: "conformance-primary",
      providerId: "openai-compatible",
      maxTokens: 16,
      messages: [{ role: "user", content: "hi" }],
    })
    expect(
      turnBody({ ...turn, personaName: "picked", skillNames: ["skill-a"], declarativePluginNames: ["plugin-a"] }),
    ).toMatchObject({ personaName: "picked", skillNames: ["skill-a"], declarativePluginNames: ["plugin-a"] })
  })

  it("sends a system override only when the case sets one", () => {
    expect("systemOverride" in turnBody(turn)).toBe(false)
    expect(turnBody({ ...turn, systemOverride: "Be brief." })).toMatchObject({ systemOverride: "Be brief." })
  })
})
