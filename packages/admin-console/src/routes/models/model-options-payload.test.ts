import { describe, expect, it } from "bun:test"
import { usesAdvancedModelConfig } from "#lib/server/license-guard-pure.ts"
import { DEFAULT_FORM, type ModelForm } from "./models-form-utils"
import { catalogueModelOptionFields, modelOptionsForLicense, modelOptionsFromForm } from "./model-options-payload"

const advancedForm: ModelForm = {
  ...DEFAULT_FORM,
  isSmallModel: true,
  reasoning: "on",
  inputModalitiesOverride: true,
  inputModalities: ["text", "image"],
  maxOutputTokens: "8192",
  temperatureMin: "0.1",
  temperatureMax: "0.9",
  temperatureDefault: "0.5",
  topP: "0.95",
  topK: "40",
  stopSequences: "END, STOP ,",
  frequencyPenalty: "0.2",
  presencePenalty: "0.1",
  seed: "7",
  responseFormatPolicy: "json",
  serviceTier: "flex",
  mistralSafePrompt: "false",
}

describe("catalogue output limit on Community", () => {
  it("does not prefill the catalogue output limit when advanced model config is unavailable", () => {
    expect(catalogueModelOptionFields(8192, false)).toEqual({ showModelOptions: false, maxOutputTokens: "" })
    expect(catalogueModelOptionFields(null, false)).toEqual({ showModelOptions: false, maxOutputTokens: "" })
  })

  it("prefills the catalogue output limit when advanced model config is available", () => {
    expect(catalogueModelOptionFields(8192, true)).toEqual({ showModelOptions: true, maxOutputTokens: "8192" })
    expect(catalogueModelOptionFields(0, true)).toEqual({ showModelOptions: false, maxOutputTokens: "" })
  })

  it("drops the catalogue output limit from a Community save so it is not advanced model config", () => {
    const saved = modelOptionsForLicense(
      { isSmallModel: true, reasoning: true, inputModalities: ["text", "image"], maxOutputTokens: 8192 },
      false,
    )
    expect(saved).toEqual({ isSmallModel: true, reasoning: true, inputModalities: ["text", "image"] })
    expect(usesAdvancedModelConfig({ providerConfig: {}, pricing: null, modelOptions: saved })).toBe(false)
  })

  it("keeps the catalogue output limit on an Enterprise save", () => {
    const saved = modelOptionsForLicense({ maxOutputTokens: 8192, reasoning: true }, true)
    expect(saved).toEqual({ maxOutputTokens: 8192, reasoning: true })
    expect(usesAdvancedModelConfig({ providerConfig: {}, pricing: null, modelOptions: saved })).toBe(true)
  })
})

describe("model options sent on save", () => {
  it("sends every option the form holds for an Enterprise caller", () => {
    expect(modelOptionsFromForm(advancedForm, true)).toEqual({
      reasoning: true,
      inputModalities: ["text", "image"],
      isSmallModel: true,
      maxOutputTokens: 8192,
      temperatureMin: 0.1,
      temperatureMax: 0.9,
      temperatureDefault: 0.5,
      topP: 0.95,
      topK: 40,
      stopSequences: ["END", "STOP"],
      frequencyPenalty: 0.2,
      presencePenalty: 0.1,
      seed: 7,
      responseFormatPolicy: "json",
      serviceTier: "flex",
      mistralSafePrompt: false,
    })
  })

  it("sends only the basic options for a Community caller, even when the form loaded stored Enterprise options", () => {
    const saved = modelOptionsFromForm(advancedForm, false)
    expect(saved).toEqual({ reasoning: true, inputModalities: ["text", "image"], isSmallModel: true })
    expect(usesAdvancedModelConfig({ providerConfig: {}, pricing: null, modelOptions: saved })).toBe(false)
  })

  it("sends no options for an untouched form", () => {
    expect(modelOptionsFromForm(DEFAULT_FORM, true)).toEqual({})
    expect(modelOptionsFromForm(DEFAULT_FORM, false)).toEqual({})
  })
})
