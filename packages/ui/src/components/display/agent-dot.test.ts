import { describe, expect, test } from "bun:test"
import { agentHexColor } from "./agent-dot"

describe("agentHexColor", () => {
  test("accepts a six digit hex colour in either case", () => {
    expect(agentHexColor("#1a2B3c")).toBe("#1a2B3c")
    expect(agentHexColor("#FFFFFF")).toBe("#FFFFFF")
  })

  test("refuses anything that could carry more than a colour into a style", () => {
    const refused = [
      "#123",
      "#12345678",
      "123456",
      "#12345g",
      " #123456",
      "#123456 ",
      "#123456;background:url(x)",
      "red",
      "var(--primary)",
      "url(https://example.test/x.png)",
      "#123456\n",
      "",
    ]
    expect(refused.map(agentHexColor)).toEqual(refused.map(() => undefined))
  })

  test("refuses values that are not strings", () => {
    expect([undefined, null, 0x123456, {}, ["#123456"]].map(agentHexColor)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})
