import { z } from "zod"

export const MarketModelSlug = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/)
  .refine((value) => !value.includes(".."), "Invalid model slug")

export const MarketRefreshBody = z.discriminatedUnion("dataset", [
  z.strictObject({ dataset: z.literal("models") }),
  z.strictObject({ dataset: z.literal("benchmarks"), benchmark: z.string().min(1).max(64) }),
  z.strictObject({ dataset: z.literal("author_models"), author: z.string().trim().min(1).max(128) }),
  z.strictObject({ dataset: z.literal("endpoint_models"), endpoint: z.string().min(1).max(64) }),
  z.strictObject({ dataset: z.literal("provider_comparison"), slug: MarketModelSlug }),
])

export type MarketRefreshBody = z.infer<typeof MarketRefreshBody>
