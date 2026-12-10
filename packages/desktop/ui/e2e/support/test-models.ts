export type TestModel = { readonly id: string; readonly name: string; readonly variants: readonly string[] }

export const TEST_PROVIDER = { id: "openai", name: "OpenAI" } as const

export const TEST_MODELS: readonly TestModel[] = [
  { id: "gpt-5-nano", name: "GPT-5 Nano", variants: ["low", "medium", "high"] },
  { id: "gpt-5-mini", name: "GPT-5 Mini", variants: [] },
]

export const TEST_LIMITS = { contextTokens: 128_000, outputTokens: 16_000 } as const
