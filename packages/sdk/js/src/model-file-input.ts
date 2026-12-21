import type { ModelCapabilities } from "./generated/types.gen.js"

export type ModelFileInput = { readonly image: boolean; readonly pdf: boolean }

export function modelFileInput(capabilities?: Pick<ModelCapabilities, "attachments" | "input">): ModelFileInput {
  return {
    image: capabilities?.attachments === true && capabilities.input.image,
    pdf: capabilities?.attachments === true && capabilities.input.pdf,
  }
}

export function acceptsModelFile(mediaType: string, input: ModelFileInput | undefined): boolean {
  if (mediaType.startsWith("image/")) return input?.image === true
  if (mediaType === "application/pdf") return input?.pdf === true
  return true
}
