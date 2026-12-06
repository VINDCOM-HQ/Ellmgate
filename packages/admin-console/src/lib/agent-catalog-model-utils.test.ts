import { describe, expect, it } from "bun:test"
import { filterAgentCatalogModels, isAgentCatalogModel } from "./agent-catalog-model-utils"

describe("agent catalog model utils", () => {
  it("keeps only llm models for agent distribution", () => {
    const models = [
      { modelType: "llm", modelId: "gpt-4o" },
      { modelType: "embedding", modelId: "text-embedding-3-small" },
      { modelId: "claude-sonnet-4" },
    ]
    expect(isAgentCatalogModel(models[0]!)).toBe(true)
    expect(isAgentCatalogModel(models[1]!)).toBe(false)
    expect(filterAgentCatalogModels(models)).toHaveLength(2)
  })

  it("infers embedding models from model ids when type is missing", () => {
    expect(isAgentCatalogModel({ modelId: "text-embedding-3-small" })).toBe(false)
  })
})
