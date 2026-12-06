import { afterAll, describe, expect, mock, test } from "bun:test"

mock.module("#db", () => ({
  db: () => {
    throw new Error("database access is not expected in this test")
  },
}))

const { findModelLimit } = await import("./models-dev")

const catalogue = {
  openai: {
    id: "openai",
    name: "OpenAI",
    env: [],
    models: {
      "gpt-small": {
        id: "gpt-small",
        name: "GPT Small",
        release_date: "2026-01-01",
        attachment: false,
        reasoning: false,
        temperature: true,
        tool_call: true,
        limit: { context: 8192, output: 2048 },
        options: {},
      },
    },
  },
}

describe("findModelLimit", () => {
  test("returns the catalogue limit for a catalogued model", () => {
    expect(findModelLimit(catalogue, "openai", "gpt-small")).toEqual({ context: 8192, output: 2048 })
  })

  test("returns undefined for an unknown model or provider", () => {
    expect(findModelLimit(catalogue, "openai", "gpt-unknown")).toBeUndefined()
    expect(findModelLimit(catalogue, "acme", "gpt-small")).toBeUndefined()
  })
})

afterAll(() => {
  mock.restore()
})
