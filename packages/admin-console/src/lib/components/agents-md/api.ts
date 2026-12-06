import type { z } from "zod"
import { consoleFetch } from "#lib/console-fetch.ts"
import { allPages } from "#lib/console-pages.ts"
import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
import { dataOf } from "@vindcom/platform-core/gateway-api/envelope"

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string }

const CONNECTION_FAILED = "The request could not be completed. Check your connection and try again."
const UNEXPECTED_REPLY = "The admin console sent an unexpected reply. Reload the page and try again."

async function readReply<T>(response: Response, schema: z.ZodType<T>): Promise<ApiResult<T>> {
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) return { ok: false, error: errorMessageOf(payload, `Request failed (${response.status})`) }
  const parsed = dataOf(schema).safeParse(payload)
  return parsed.success ? { ok: true, data: parsed.data.data } : { ok: false, error: UNEXPECTED_REPLY }
}

export async function requestJson<T>(schema: z.ZodType<T>, url: string): Promise<ApiResult<T>> {
  try {
    return await readReply(await consoleFetch(url), schema)
  } catch {
    return { ok: false, error: CONNECTION_FAILED }
  }
}

export async function sendJson(url: string, method: string, body?: unknown): Promise<ApiResult<null>> {
  try {
    const response = await consoleFetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (response.ok) return { ok: true, data: null }
    const payload: unknown = await response.json().catch(() => null)
    return { ok: false, error: errorMessageOf(payload, `Request failed (${response.status})`) }
  } catch {
    return { ok: false, error: CONNECTION_FAILED }
  }
}

export async function requestAllPages<T>(schema: z.ZodType<T>, url: string): Promise<ApiResult<T[]>> {
  try {
    const response = await allPages(url)
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) return { ok: false, error: errorMessageOf(payload, `Request failed (${response.status})`) }
    const parsed = dataOf(schema.array()).safeParse(payload)
    return parsed.success ? { ok: true, data: parsed.data.data } : { ok: false, error: UNEXPECTED_REPLY }
  } catch {
    return { ok: false, error: CONNECTION_FAILED }
  }
}
