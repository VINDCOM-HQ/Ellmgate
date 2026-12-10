import { describe, expect, test } from "bun:test"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import { servedModelOptions } from "./gateway-model-options"

const advanced = {
  maxOutputTokens: 512,
  temperatureMin: 0.1,
  temperatureMax: 0.8,
  temperatureDefault: 0.3,
  topP: 0.9,
  topK: 40,
  stopSequences: ["END"],
  frequencyPenalty: 0.5,
  presencePenalty: -0.5,
  seed: 4242,
  responseFormatPolicy: "json",
  serviceTier: "flex",
  googleSafetySettings: [{ category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_ONLY_HIGH" }],
  mistralSafePrompt: true,
  cohereSafetyMode: "STRICT",
}

describe("servedModelOptions", () => {
  test("serves every enforced option when the customModels licence is active", () => {
    const served = servedModelOptions({ ...advanced, reasoning: true, isSmallModel: false }, true)
    expect(served).toEqual({ readable: true, options: advanced })
    if (served.readable && served.options)
      expect(GatewayCatalogueApi.ModelOptions.parse(served.options)).toEqual(advanced)
  })

  test("never serves the engine-only keys or keys the gateway does not enforce", () => {
    const served = servedModelOptions(
      { reasoning: true, isSmallModel: true, anthropicInferenceGeo: "us", bedrockGeoPrefix: "eu", maxOutputTokens: 9 },
      true,
    )
    expect(served).toEqual({ readable: true, options: { maxOutputTokens: 9 } })
  })

  test("serves nothing without the customModels licence, so the gateway applies none", () => {
    expect(servedModelOptions(advanced, false)).toEqual({ readable: true, options: undefined })
  })

  test("serves nothing for a model with no advanced options", () => {
    expect(servedModelOptions({}, true)).toEqual({ readable: true, options: undefined })
    expect(servedModelOptions({ reasoning: true }, true)).toEqual({ readable: true, options: undefined })
  })

  test("reports stored options that no longer parse so the model is not served", () => {
    expect(servedModelOptions({ maxOutputTokens: "lots" }, true)).toEqual({ readable: false })
    expect(servedModelOptions({ serviceTier: "priority" }, true)).toEqual({ readable: false })
    expect(servedModelOptions("not an object", true)).toEqual({ readable: false })
  })

  test("an unlicensed model with unreadable options is still served without options", () => {
    expect(servedModelOptions({ maxOutputTokens: "lots" }, false)).toEqual({ readable: true, options: undefined })
  })
})
