import { z } from "zod"

export const FolderName = z
  .string()
  .trim()
  .min(1)
  .refine((name) => Array.from(name).length <= 100)

export function folderNameFrom(draft: string): string | null {
  const parsed = FolderName.safeParse(draft)
  return parsed.success ? parsed.data : null
}
