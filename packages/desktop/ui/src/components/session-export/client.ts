import { z } from "zod"
import { engineRefusalOf, idempotencyKey } from "@ellmgate-ai/sdk"
import { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { engineApi, engineBaseUrl, engineReply, type EngineFetch, type EngineReply } from "@/utils/engine-sdk"

export type SessionExportFetch = EngineFetch

export type SessionExportClientInput = {
  readonly baseUrl: string
  readonly fetch: SessionExportFetch
  readonly directory?: string
}

export type SessionExportFailure = {
  readonly ok: false
  readonly status: number
  readonly code: string
  readonly message?: string
}

export type SessionExportResult<T> = { readonly ok: true; readonly data: T } | SessionExportFailure

export const NETWORK_ERROR_CODE = "network_error"
export const INVALID_RESPONSE_CODE = "invalid_response"
export const UNKNOWN_ERROR_CODE = "unknown_error"
export const INVALID_REQUEST_CODE = "invalid_request"

export function normaliseBaseUrl(baseUrl: string): string {
  return engineBaseUrl(baseUrl)
}

export function failureFromBody(status: number, body: unknown): SessionExportFailure {
  const refusal = engineRefusalOf(body, status)
  if (refusal.code === "unexpected_reply") return { ok: false, status, code: UNKNOWN_ERROR_CODE, message: undefined }
  return { ok: false, status, code: refusal.code, message: refusal.message }
}

export function parseResponseBody<S extends z.ZodType>(
  schema: S,
  status: number,
  body: unknown,
): SessionExportResult<z.infer<S>> {
  if (status < 200 || status >= 300) return failureFromBody(status, body)
  const parsed = schema.safeParse(body)
  if (!parsed.success) return { ok: false, status, code: INVALID_RESPONSE_CODE }
  return { ok: true, data: parsed.data }
}

function settled<S extends z.ZodType>(schema: S, reply: EngineReply | null): SessionExportResult<z.infer<S>> {
  if (!reply) return { ok: false, status: 0, code: NETWORK_ERROR_CODE }
  const ok = reply.status >= 200 && reply.status < 300
  return parseResponseBody(schema, reply.status, ok ? reply.data : reply.error)
}

function dataOf<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return z.object({ data: schema }).transform((body): T => body.data)
}

export function createSessionExportClient(input: SessionExportClientInput) {
  const api = engineApi(input)
  return {
    policy: async () =>
      settled(dataOf(SessionExportApi.PolicyStatus), await engineReply(() => api.getSessionExportPolicy())),
    preview: async (sessionId: string) =>
      settled(
        dataOf(SessionExportApi.Preview),
        await engineReply(() =>
          api.previewSessionExport({ sessionId, sessionExportPreviewRequest: { surface: "desktop" } }),
        ),
      ),
    create: async (sessionId: string, body: SessionExportApi.CreateRequest) => {
      const parsed = SessionExportApi.CreateRequest.safeParse(body)
      if (!parsed.success) return { ok: false as const, status: 0, code: INVALID_REQUEST_CODE }
      return settled(
        dataOf(SessionExportApi.Receipt),
        await engineReply(() =>
          api.createSessionExport({
            sessionId,
            "Idempotency-Key": idempotencyKey(),
            createSessionExportRequest: parsed.data,
          }),
        ),
      )
    },
    list: async (scope: "mine" | "shared") =>
      settled(SessionExportApi.SummaryList, await engineReply(() => api.listSessionExports({ scope }))),
    audience: async (query: string) =>
      settled(
        dataOf(SessionExportApi.AudienceCandidates),
        await engineReply(() =>
          api.searchSessionExportAudience({
            query: query.trim().slice(0, SessionExportApi.AUDIENCE_QUERY_MAX_CHARS),
          }),
        ),
      ),
    revoke: async (exportId: string) =>
      settled(dataOf(SessionExportApi.Revocation), await engineReply(() => api.revokeSessionExport({ exportId }))),
  }
}

export type SessionExportClient = ReturnType<typeof createSessionExportClient>
