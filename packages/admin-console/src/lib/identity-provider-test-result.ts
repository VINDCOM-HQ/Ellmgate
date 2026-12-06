import { z } from "zod"

const SUCCESS_TEXT = "Discovery succeeded. The identity provider is reachable."
const FALLBACK_TEXT = "Discovery failed: unknown error"

const IdpTestResult = z.union([
  z.object({ ok: z.literal(true) }).passthrough(),
  z
    .object({
      ok: z.literal(false),
      message: z.string().min(1).max(300),
      status: z.number().int().min(100).max(599).optional(),
      requestId: z.string().uuid().optional(),
    })
    .passthrough(),
])

export function describeIdpTestResult(data: unknown): { ok: boolean; text: string } {
  const parsed = IdpTestResult.safeParse(data)
  if (!parsed.success) return { ok: false, text: FALLBACK_TEXT }
  if (parsed.data.ok) return { ok: true, text: SUCCESS_TEXT }
  const status = parsed.data.status ? ` (HTTP ${parsed.data.status})` : ""
  const reference = parsed.data.requestId ? ` Support reference: ${parsed.data.requestId}` : ""
  return { ok: false, text: `Discovery failed: ${parsed.data.message}${status}${reference}` }
}
