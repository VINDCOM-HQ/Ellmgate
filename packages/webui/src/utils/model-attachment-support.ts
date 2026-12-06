import type { ChatProvider, ModelInputModality } from "@vindcom/platform-core/gateway-api/schemas.gen"
import type { SelectedChatModel } from "@/types/chat-provider"

export const MODEL_IMAGE_INPUT_NOTICE =
  "This model does not accept images. Choose a model that does, or remove the image."

export const MODEL_PDF_INPUT_NOTICE =
  "This model does not accept PDF files. Choose a model that does, or remove the PDF."

type BinaryInput = {
  readonly modality: ModelInputModality
  readonly notice: string
  readonly matches: (mime: string) => boolean
}

const BINARY_INPUTS: readonly BinaryInput[] = [
  { modality: "image", notice: MODEL_IMAGE_INPUT_NOTICE, matches: (mime) => mime.startsWith("image/") },
  { modality: "pdf", notice: MODEL_PDF_INPUT_NOTICE, matches: (mime) => mime === "application/pdf" },
]

export function selectedModelInputModalities(
  providers: readonly ChatProvider[] | undefined,
  selection: SelectedChatModel | null | undefined,
): readonly ModelInputModality[] | undefined {
  if (!providers || !selection) return undefined
  const provider = providers.find((candidate) => candidate.id === selection.providerId)
  return provider?.models[selection.modelId]?.inputModalities ?? undefined
}

export function unsupportedAttachmentNotice(
  mimes: readonly string[],
  accepted: readonly ModelInputModality[] | undefined,
): string | null {
  if (!accepted) return null
  const refused = BINARY_INPUTS.find(
    (input) => !accepted.includes(input.modality) && mimes.some((mime) => input.matches(mime.toLowerCase())),
  )
  return refused?.notice ?? null
}
