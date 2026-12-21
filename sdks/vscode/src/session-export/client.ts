import type { z } from "zod"
import {
  zCreateSessionExportResponse,
  zGetSessionExportPolicyResponse,
  zListSessionExportsResponse,
  zPreviewSessionExportResponse,
  zSearchSessionExportAudienceResponse,
} from "@ellmgate-ai/sdk/engine-zod"
import { EngineExport } from "./engine-export"
import { engineDataOf, refusalOf } from "../panel/engine-v1"

export interface EngineResponse {
  status: number
  ok: boolean
  json(): Promise<unknown>
}

export interface EngineRequestInit {
  method: "GET" | "POST" | "DELETE"
  query?: Record<string, string>
  body?: unknown
  idempotent?: boolean
}

export type EngineRequest = (pathname: string, init: EngineRequestInit) => Promise<EngineResponse>

export interface ClientFailure {
  ok: false
  status: number
  code: string
  message: string
}

export type ClientResult<T> = { ok: true; data: T } | ClientFailure

export const UNREACHABLE_CODE = "engine_unreachable"
export const INVALID_RESPONSE_CODE = "invalid_response"
export const SURFACE = "vscode"

export class SessionExportClient {
  constructor(private readonly request: EngineRequest) {}

  policy(): Promise<ClientResult<EngineExport.PolicyStatus>> {
    return this.call("/session-export-policy", { method: "GET" }, zGetSessionExportPolicyResponse.shape.data, true)
  }

  preview(sessionId: string): Promise<ClientResult<EngineExport.Preview>> {
    return this.call(
      `/sessions/${encodeURIComponent(sessionId)}/export-previews`,
      { method: "POST", body: { surface: SURFACE } },
      zPreviewSessionExportResponse.shape.data,
      true,
    )
  }

  exportSession(sessionId: string, body: EngineExport.CreateRequest): Promise<ClientResult<EngineExport.Receipt>> {
    return this.call(
      `/sessions/${encodeURIComponent(sessionId)}/exports`,
      { method: "POST", body, idempotent: true },
      zCreateSessionExportResponse.shape.data,
      true,
    )
  }

  list(scope: "mine" | "shared"): Promise<ClientResult<EngineExport.SummaryList>> {
    return this.call("/session-exports", { method: "GET", query: { scope } }, zListSessionExportsResponse, false)
  }

  audience(query: string): Promise<ClientResult<EngineExport.AudienceCandidates>> {
    return this.call(
      "/session-export-audience",
      { method: "GET", query: { query: query.trim().slice(0, EngineExport.AUDIENCE_QUERY_MAX_CHARS) } },
      zSearchSessionExportAudienceResponse.shape.data,
      true,
    )
  }

  private async call<S extends z.ZodType>(
    pathname: string,
    init: EngineRequestInit,
    schema: S,
    enveloped: boolean,
  ): Promise<ClientResult<z.output<S>>> {
    const response = await this.send(pathname, init)
    if (!response)
      return { ok: false, status: 0, code: UNREACHABLE_CODE, message: "The Ellmgate engine did not answer." }
    const body = await readJson(response)
    if (!response.ok) return failureFrom(response.status, body)
    const parsed = schema.safeParse(enveloped ? engineDataOf(body) : body)
    if (!parsed.success) return invalidResponse(response.status)
    return { ok: true, data: parsed.data }
  }

  private async send(pathname: string, init: EngineRequestInit): Promise<EngineResponse | undefined> {
    try {
      return await this.request(pathname, init)
    } catch {
      return undefined
    }
  }
}

async function readJson(response: EngineResponse): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function invalidResponse(status: number): ClientFailure {
  return { ok: false, status, code: INVALID_RESPONSE_CODE, message: "The engine sent an unexpected response." }
}

export function failureFrom(status: number, body: unknown): ClientFailure {
  const refusal = refusalOf(status, body)
  return {
    ok: false,
    status,
    code: refusal?.code ?? `http_${status}`,
    message: refusal?.message ?? `The engine refused the request (${status}).`,
  }
}
