import { z } from "zod"

export const ManifestCategory = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    count: z.number().int().nonnegative(),
    limited: z.boolean(),
  })
  .strict()

export const ManifestSource = z
  .object({
    name: z.string().min(1),
    licence: z.string().min(1),
    url: z.string().min(1),
    commit: z.string().nullable(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    entries: z.number().int().nonnegative(),
  })
  .strict()

export const PackManifest = z
  .object({
    format: z.literal(1),
    version: z.string().regex(/^\d{4}\.\d{2}\.\d{2}-\d+$/),
    createdAt: z.string().datetime(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    entryCount: z.number().int().nonnegative(),
    categories: z.array(ManifestCategory),
    sources: z.array(ManifestSource),
  })
  .strict()
export type PackManifest = z.infer<typeof PackManifest>

export function parseManifest(text: string): PackManifest {
  return PackManifest.parse(JSON.parse(text))
}
