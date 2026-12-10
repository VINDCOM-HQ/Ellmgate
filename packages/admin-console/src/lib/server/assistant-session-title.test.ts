import { describe, expect, it } from "bun:test"
import { describeChat, isAutomaticTitle } from "./assistant-session-title"

describe("describeChat", () => {
  it("names a page question", () => {
    expect(describeChat("what page are we on?", "You’re on Operations › Agents.")).toBe("Which page is open")
  })

  it("names a capability question from the reply", () => {
    expect(
      describeChat(
        "what can you help me with?",
        "I can help you understand the admin console and analyze read-only platform data.",
      ),
    ).toBe("The admin console and analyze read-only platform data")
  })

  it("names a greeting from the reply", () => {
    expect(describeChat("hey", "Hey! What would you like to check on the Agents page?")).toBe(
      "What would you like to check on the Agents page",
    )
  })

  it("turns a direct request into a short description", () => {
    expect(describeChat("show me usage by department")).toBe("Show me usage by department")
  })
})

describe("isAutomaticTitle", () => {
  it("treats the default title and the raw first line as automatic", () => {
    expect(isAutomaticTitle("Console assistant", "hey")).toBe(true)
    expect(isAutomaticTitle("hey", "hey")).toBe(true)
    expect(isAutomaticTitle("Fleet usage", "hey")).toBe(false)
  })
})
