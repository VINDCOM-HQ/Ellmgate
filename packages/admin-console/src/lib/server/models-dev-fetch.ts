import { parseEntityTag } from "#lib/server/conditional-request.ts"
import { consoleUserAgent } from "#lib/server/console-user-agent.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"
import { parseModelsDevCatalogue, type ModelsDevData } from "#lib/server/models-dev-catalogue.ts"

export const MODELS_DEV_URL = "https://models.dev/api.json"
export const MODELS_DEV_MAX_BYTES = 16 * 1024 * 1024

const FETCH_TIMEOUT_MS = 30_000
const MAX_ETAG_LENGTH = 512

export type ModelsDevFetchFailure = "status" | "too_large" | "malformed"

export class ModelsDevFetchError extends Error {
  readonly reason: ModelsDevFetchFailure
  readonly status: number | null

  constructor(reason: ModelsDevFetchFailure, status: number | null = null) {
    super(`The model catalogue download failed (${reason})`)
    this.name = "ModelsDevFetchError"
    this.reason = reason
    this.status = status
  }
}

export type ModelsDevFetch =
  | { readonly kind: "updated"; readonly data: ModelsDevData; readonly etag: string | null }
  | { readonly kind: "unchanged" }

function requestHeaders(etag: string | null): Record<string, string> {
  const base = { Accept: "application/json", "User-Agent": consoleUserAgent("Admin-Console") }
  return etag ? { ...base, "If-None-Match": etag } : base
}

function responseEtag(response: Response): string | null {
  const etag = response.headers.get("etag")?.trim() ?? ""
  if (etag.length === 0 || etag.length > MAX_ETAG_LENGTH) return null
  return parseEntityTag(etag) ? etag : null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new ModelsDevFetchError("malformed")
  }
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

export async function fetchModelsDevCatalogue(etag: string | null): Promise<ModelsDevFetch> {
  const response = await fetch(MODELS_DEV_URL, {
    method: "GET",
    headers: requestHeaders(etag),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (response.status === 304) {
    await cancelBody(response)
    return { kind: "unchanged" }
  }
  if (!response.ok) {
    await cancelBody(response)
    throw new ModelsDevFetchError("status", response.status)
  }
  const text = await readCappedResponseText(response, MODELS_DEV_MAX_BYTES)
  if (text === null) throw new ModelsDevFetchError("too_large")
  const data = parseModelsDevCatalogue(parseJson(text))
  if (!data) throw new ModelsDevFetchError("malformed")
  return { kind: "updated", data, etag: responseEtag(response) }
}
