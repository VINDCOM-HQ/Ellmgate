export type InputKind = "text" | "image" | "audio" | "video" | "pdf"

export const INPUT_KINDS: readonly InputKind[] = ["text", "image", "audio", "video", "pdf"]

export type DescribedModel = {
  id: string
  name: string
  provider: { name: string }
  capabilities: { reasoning: boolean; input: Record<InputKind, boolean> }
  limits: { contextTokens: number }
}

export type VendorKey = "anthropic" | "openai" | "google" | "xai" | "meta"

const VENDOR_PATTERNS: ReadonlyArray<readonly [VendorKey, RegExp]> = [
  ["anthropic", /claude|anthropic/],
  ["openai", /gpt|o[1-4]|codex|openai/],
  ["google", /gemini|palm|bard|google/],
  ["xai", /grok|xai/],
  ["meta", /llama|meta/],
]

export function vendorOf(model: Pick<DescribedModel, "id" | "name">): VendorKey | undefined {
  const haystack = `${model.id} ${model.name}`.toLowerCase()
  return VENDOR_PATTERNS.find(([, pattern]) => pattern.test(haystack))?.[0]
}

export function acceptedInputs(model: Pick<DescribedModel, "capabilities">): InputKind[] {
  const input = model.capabilities.input
  return INPUT_KINDS.filter((kind) => input[kind])
}

export function supportsReasoning(model: Pick<DescribedModel, "capabilities">): boolean {
  return model.capabilities.reasoning
}
