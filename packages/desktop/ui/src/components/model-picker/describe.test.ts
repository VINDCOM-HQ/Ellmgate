import { describe, expect, test } from "bun:test"
import { acceptedInputs, supportsReasoning, vendorOf } from "./describe"

describe("vendorOf", () => {
  test("recognises vendors from the id or name", () => {
    expect(vendorOf({ id: "claude-x", name: "Something" })).toBe("anthropic")
    expect(vendorOf({ id: "x", name: "GPT Large" })).toBe("openai")
    expect(vendorOf({ id: "gemini-pro", name: "" })).toBe("google")
    expect(vendorOf({ id: "grok-2", name: "" })).toBe("xai")
    expect(vendorOf({ id: "llama-3", name: "" })).toBe("meta")
    expect(vendorOf({ id: "mistral", name: "Mistral" })).toBeUndefined()
  })
})

describe("acceptedInputs", () => {
  test("reads capabilities in a fixed order", () => {
    const input = { text: true, image: false, audio: false, video: true, pdf: true }
    expect(acceptedInputs({ capabilities: { reasoning: false, input } })).toEqual(["text", "video", "pdf"])
  })
})

describe("supportsReasoning", () => {
  test("reads the reasoning capability", () => {
    const input = { text: true, image: false, audio: false, video: false, pdf: false }
    expect(supportsReasoning({ capabilities: { reasoning: false, input } })).toBe(false)
    expect(supportsReasoning({ capabilities: { reasoning: true, input } })).toBe(true)
  })
})
