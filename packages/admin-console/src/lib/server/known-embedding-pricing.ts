export type KnownEmbeddingRates = {
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  cacheWritePerMillion: number
}

const KNOWN_EMBEDDING_INPUT_RATES: Readonly<Record<string, number>> = {
  "text-embedding-3-small": 0.02,
  "text-embedding-3-large": 0.13,
  "text-embedding-ada-002": 0.1,
  "text-embedding-004": 0.025,
  "text-embedding-005": 0.025,
  "gemini-embedding-001": 0.15,
  "embed-english-v3.0": 0.1,
  "embed-multilingual-v3.0": 0.1,
  "embed-v4.0": 0.12,
}

export function correctCommonEmbeddingModelIdTypos(modelId: string): string {
  return modelId.trim().replace(/^test-embedding\b/i, "text-embedding")
}

export function lookupKnownEmbeddingRates(modelId: string): KnownEmbeddingRates | null {
  const inputPerMillion = KNOWN_EMBEDDING_INPUT_RATES[correctCommonEmbeddingModelIdTypos(modelId).toLowerCase()]
  if (inputPerMillion === undefined) return null
  return { inputPerMillion, outputPerMillion: 0, cacheReadPerMillion: 0, cacheWritePerMillion: 0 }
}
