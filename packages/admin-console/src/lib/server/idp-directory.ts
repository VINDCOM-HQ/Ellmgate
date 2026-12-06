import { z } from "zod"

export function isUuidString(s: string): boolean {
  return z.string().uuid().safeParse(s).success
}
