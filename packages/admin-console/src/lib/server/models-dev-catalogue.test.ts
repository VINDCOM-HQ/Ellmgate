import { describe, expect, test } from "bun:test"
import { parseModelsDevCatalogue } from "./models-dev-catalogue"

const model = {
  id: "gpt-small",
  name: "GPT Small",
  release_date: "2026-01-01",
  reasoning: false,
  tool_call: true,
  limit: { context: 8192, output: 2048 },
  cost: { input: 1, output: 2, cache_read: 0.5 },
}

describe("parseModelsDevCatalogue", () => {
  test("keeps the catalogued fields of a well-formed provider and model", () => {
    const parsed = parseModelsDevCatalogue({
      openai: { id: "openai", name: "OpenAI", env: ["OPENAI_API_KEY"], models: { "gpt-small": model } },
    })
    expect(parsed?.openai?.models["gpt-small"]).toMatchObject(model)
  })

  test("drops a malformed model and a malformed provider but keeps their valid neighbours", () => {
    const parsed = parseModelsDevCatalogue({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: { "gpt-small": model, broken: { id: "broken", limit: { context: "big" } } },
      },
      acme: { id: "acme", models: [] },
    })
    expect(Object.keys(parsed ?? {})).toEqual(["openai"])
    expect(Object.keys(parsed?.openai?.models ?? {})).toEqual(["gpt-small"])
  })

  test("rejects negative or non-finite prices", () => {
    const parsed = parseModelsDevCatalogue({
      openai: {
        id: "openai",
        name: "OpenAI",
        models: { "gpt-small": model, free: { ...model, id: "free", cost: { input: -1, output: 2 } } },
      },
    })
    expect(Object.keys(parsed?.openai?.models ?? {})).toEqual(["gpt-small"])
  })

  test("keeps a model whose experimental field lists service modes, with its limit and cost", () => {
    const withModes = {
      ...model,
      id: "glm-5p3",
      limit: { context: 1048573, output: 262144 },
      experimental: { modes: { priority: { cost: { input: 1.75, output: 5.5 } } } },
    }
    const parsed = parseModelsDevCatalogue({
      fireworks: { id: "fireworks", name: "Fireworks", models: { "glm-5p3": withModes } },
    })
    const kept = parsed?.fireworks?.models["glm-5p3"]
    expect(kept?.limit).toEqual({ context: 1048573, output: 262144 })
    expect(kept?.cost).toEqual(model.cost)
    expect(kept?.experimental).toBe(false)
  })

  test("still marks a model experimental only when the catalogue says true", () => {
    const parsed = parseModelsDevCatalogue({
      openai: { id: "openai", name: "OpenAI", models: { preview: { ...model, id: "preview", experimental: true } } },
    })
    expect(parsed?.openai?.models.preview?.experimental).toBe(true)
  })

  test("drops an unexpected descriptive field instead of the whole model", () => {
    const odd = {
      ...model,
      id: "odd",
      status: "preview",
      modalities: { input: ["text", "file"], output: ["text"] },
      family: 7,
      reasoning: "sometimes",
    }
    const parsed = parseModelsDevCatalogue({ openai: { id: "openai", name: "OpenAI", models: { odd } } })
    const kept = parsed?.openai?.models.odd
    expect(kept?.limit).toEqual(model.limit)
    expect(kept?.status).toBeUndefined()
    expect(kept?.modalities).toBeUndefined()
    expect(kept?.family).toBeUndefined()
    expect(kept?.reasoning).toBeUndefined()
  })

  test("answers null for a document that is not a catalogue or holds no valid provider", () => {
    expect(parseModelsDevCatalogue(null)).toBeNull()
    expect(parseModelsDevCatalogue([])).toBeNull()
    expect(parseModelsDevCatalogue({ acme: { id: "acme" } })).toBeNull()
  })
})
