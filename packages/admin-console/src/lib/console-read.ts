import type { z } from "zod"
import { dataOf } from "@vindcom/platform-core/gateway-api/envelope"

export async function readData<T>(response: Response, schema: z.ZodType<T>): Promise<T | null> {
  const payload: unknown = await response.json().catch(() => null)
  const parsed = dataOf(schema).safeParse(payload)
  return parsed.success ? parsed.data.data : null
}
