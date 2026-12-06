import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { fingerprint, replayOnce } from "#lib/server/operational-log-idempotency.ts"
import { IDEMPOTENCY_KEY_PATTERN } from "@vindcom/platform-core/schemas/observability-log"
import type { CreatedOnce } from "@vindcom/platform-core/http/created-once"

const StoredCreate = z.strictObject({
  status: z.number().int().min(200).max(299),
  location: z.string().nullable(),
  body: z.json(),
})
type StoredCreate = z.infer<typeof StoredCreate>

export type CreateCaller = CreatedOnce.Caller

export type CreatedOnceOptions = CreatedOnce.Options

const DataBody = z.looseObject({ data: z.record(z.string(), z.json()) })

function withoutSecrets(body: unknown, secretFields: readonly string[]): unknown {
  const parsed = DataBody.safeParse(body)
  if (secretFields.length === 0 || !parsed.success) return body
  const data = Object.fromEntries(Object.entries(parsed.data.data).filter(([field]) => !secretFields.includes(field)))
  return { ...parsed.data, data }
}

function optionalIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("idempotency-key")
  if (raw === null) return null
  if (!IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new ApiError(400, "The Idempotency-Key header is not valid", "invalid_idempotency_key")
  }
  return raw
}

async function stored(
  response: Response,
  secretFields: readonly string[],
): Promise<{ stored: StoredCreate; first: StoredCreate }> {
  const body: unknown = await response.json()
  const reply = { status: response.status, location: response.headers.get("location") }
  return {
    stored: StoredCreate.parse({ ...reply, body: withoutSecrets(body, secretFields) }),
    first: StoredCreate.parse({ ...reply, body }),
  }
}

class CreateRefused extends Error {
  constructor(readonly response: Response) {
    super("The create was refused")
    this.name = "CreateRefused"
  }
}

function answer(reply: StoredCreate, status: number): Response {
  return Response.json(reply.body, {
    status,
    headers: { "Cache-Control": "no-store", ...(reply.location ? { Location: reply.location } : {}) },
  })
}

export async function createdOnce(
  routeId: string,
  request: Request,
  caller: CreateCaller,
  input: unknown,
  create: () => Promise<Response>,
  options: CreatedOnceOptions = {},
): Promise<Response> {
  const key = optionalIdempotencyKey(request)
  if (key === null) return create()
  const scope = `console-create:${routeId}:${caller.tenantId}:${caller.userId}`
  const bodyFingerprint = await fingerprint(new TextEncoder().encode(JSON.stringify(input ?? null)))
  const firstReplies = new Map<string, StoredCreate>()
  try {
    const outcome = await replayOnce(scope, key, bodyFingerprint, StoredCreate, async () => {
      const response = await create()
      if (!response.ok) throw new CreateRefused(response)
      const replies = await stored(response, options.secretFields ?? [])
      firstReplies.set(key, replies.first)
      return replies.stored
    })
    if (outcome.replayed) return answer(outcome.reply, 200)
    return answer(firstReplies.get(key) ?? outcome.reply, outcome.reply.status)
  } catch (error) {
    if (error instanceof CreateRefused) return error.response
    throw error
  }
}
