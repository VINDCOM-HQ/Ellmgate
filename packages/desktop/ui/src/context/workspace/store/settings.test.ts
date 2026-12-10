import { describe, expect, test } from "bun:test"
import { configuredModelReference } from "./settings"

describe("managed settings readers", () => {
  test("names the deployment default model as provider/model", () => {
    const settings = {
      defaultModel: { providerId: "openai", modelId: "gpt" },
      compaction: { autoDisabledByOrganisation: false },
      sessionExports: null,
      effortPolicy: null,
      logging: null,
      execution: { elevated: false, kinds: [], effective: "refuse" as const },
    }
    expect(configuredModelReference(settings)).toBe("openai/gpt")
    expect(configuredModelReference({ ...settings, defaultModel: null })).toBeUndefined()
    expect(configuredModelReference(undefined)).toBeUndefined()
  })
})
