import { describe, expect, it } from "bun:test"
import type { ModelsDevData } from "#lib/server/models-dev.ts"
import { inCreationOrder, providerDefaultModelId, providerDefaults } from "#lib/server/provider-default-model.ts"

const catalogue: ModelsDevData = {
  openai: {
    id: "openai",
    name: "OpenAI",
    models: {
      "gpt-old": { id: "gpt-old", name: "GPT Old", status: "deprecated" },
      "gpt-lab": { id: "gpt-lab", name: "GPT Lab", experimental: true },
      "gpt-5": { id: "gpt-5", name: "GPT-5" },
    },
  },
}

describe("providerDefaultModelId", () => {
  it("skips deprecated and experimental models", () => {
    expect(providerDefaultModelId(catalogue, "openai", ["gpt-old", "gpt-lab", "gpt-5"])).toBe("gpt-5")
  })

  it("falls back to the first model when none qualifies", () => {
    expect(providerDefaultModelId(catalogue, "openai", ["gpt-old", "gpt-lab"])).toBe("gpt-old")
  })

  it("treats a model unknown to the catalogue as a candidate", () => {
    expect(providerDefaultModelId(catalogue, "acme", ["acme-1", "acme-2"])).toBe("acme-1")
  })

  it("has no default for a provider without models", () => {
    expect(providerDefaultModelId(catalogue, "openai", [])).toBeUndefined()
  })
})

describe("providerDefaults", () => {
  it("names one default per provider in delivery order", () => {
    expect(
      providerDefaults(catalogue, [
        { providerId: "openai", modelId: "gpt-old" },
        { providerId: "acme", modelId: "acme-1" },
        { providerId: "openai", modelId: "gpt-5" },
      ]),
    ).toEqual([
      { providerId: "openai", modelId: "gpt-5" },
      { providerId: "acme", modelId: "acme-1" },
    ])
  })

  it("is empty when no model is approved", () => {
    expect(providerDefaults(catalogue, [])).toEqual([])
  })
})

describe("inCreationOrder", () => {
  const row = (id: string, modelId: string, createdAt: string) => ({
    id,
    providerId: "acme",
    modelId,
    createdAt: new Date(createdAt),
  })
  const first = row("00000000-0000-4000-8000-000000000002", "acme-first", "2026-01-01T00:00:00.000Z")
  const second = row("00000000-0000-4000-8000-000000000001", "acme-second", "2026-01-02T00:00:00.000Z")
  const sameTime = row("00000000-0000-4000-8000-000000000003", "acme-same-time", "2026-01-01T00:00:00.000Z")

  it("keeps the provider default on the first model added, whatever order the rows were read in", () => {
    for (const read of [
      [second, first],
      [first, second],
    ]) {
      expect(
        providerDefaultModelId(
          catalogue,
          "acme",
          inCreationOrder(read).map((model) => model.modelId),
        ),
      ).toBe("acme-first")
    }
  })

  it("breaks a creation time tie by id, so the order never depends on the read", () => {
    expect(inCreationOrder([sameTime, second, first]).map((model) => model.modelId)).toEqual([
      "acme-first",
      "acme-same-time",
      "acme-second",
    ])
    expect(inCreationOrder([first, sameTime, second]).map((model) => model.modelId)).toEqual([
      "acme-first",
      "acme-same-time",
      "acme-second",
    ])
  })

  it("returns a new array and leaves the rows it was given untouched", () => {
    const read = [second, first]
    const ordered = inCreationOrder(read)
    expect(ordered).not.toBe(read)
    expect(read.map((model) => model.modelId)).toEqual(["acme-second", "acme-first"])
  })
})
