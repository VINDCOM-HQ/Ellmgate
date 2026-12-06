import { describe, expect, it } from "bun:test"
import type { ChatProvider } from "@vindcom/platform-core/gateway-api/schemas.gen"
import {
  MODEL_IMAGE_INPUT_NOTICE,
  MODEL_PDF_INPUT_NOTICE,
  selectedModelInputModalities,
  unsupportedAttachmentNotice,
} from "./model-attachment-support"

const providers: ChatProvider[] = [
  {
    id: "fireworks-ai",
    name: "Fireworks",
    defaultModelId: "glm",
    authType: "api_key",
    userConnected: null,
    models: {
      glm: { id: "glm", name: "GLM 5.3", limit: { context: 128000, output: 8192 }, inputModalities: ["text"] },
      vision: {
        id: "vision",
        name: "Vision",
        limit: { context: 128000, output: 8192 },
        inputModalities: ["text", "image"],
      },
      unknown: { id: "unknown", name: "Unknown", limit: { context: 128000, output: 8192 } },
    },
  },
]

describe("selectedModelInputModalities", () => {
  it("reads the selected model's catalogue modalities", () => {
    expect(selectedModelInputModalities(providers, { providerId: "fireworks-ai", modelId: "glm" })).toEqual(["text"])
  })

  it("is undefined when the model, provider or list is unknown", () => {
    expect(selectedModelInputModalities(providers, { providerId: "fireworks-ai", modelId: "unknown" })).toBeUndefined()
    expect(selectedModelInputModalities(providers, { providerId: "openai", modelId: "gpt-5" })).toBeUndefined()
    expect(selectedModelInputModalities(undefined, { providerId: "fireworks-ai", modelId: "glm" })).toBeUndefined()
    expect(selectedModelInputModalities(providers, null)).toBeUndefined()
  })
})

describe("unsupportedAttachmentNotice", () => {
  it("stops an image for a text-only model", () => {
    expect(unsupportedAttachmentNotice(["image/png"], ["text"])).toBe(MODEL_IMAGE_INPUT_NOTICE)
    expect(MODEL_IMAGE_INPUT_NOTICE).toBe(
      "This model does not accept images. Choose a model that does, or remove the image.",
    )
  })

  it("stops a PDF for a model without PDF input", () => {
    expect(unsupportedAttachmentNotice(["application/pdf"], ["text", "image"])).toBe(MODEL_PDF_INPUT_NOTICE)
  })

  it("reports the image first when both kinds are unsupported", () => {
    expect(unsupportedAttachmentNotice(["application/pdf", "image/jpeg"], ["text"])).toBe(MODEL_IMAGE_INPUT_NOTICE)
  })

  it("lets images through for a model that accepts them", () => {
    expect(unsupportedAttachmentNotice(["image/png", "image/webp"], ["text", "image"])).toBeNull()
  })

  it("never stops plain text attachments", () => {
    expect(unsupportedAttachmentNotice(["text/plain"], ["text"])).toBeNull()
  })

  it("keeps today's behaviour when the model's modalities are unknown", () => {
    expect(unsupportedAttachmentNotice(["image/png", "application/pdf"], undefined)).toBeNull()
  })
})
