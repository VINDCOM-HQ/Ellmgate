import { engineErrorOf, type EngineEndpoint, type EngineErrorBody } from "@ellmgate-ai/sdk/engine-http"
import {
  CLIENT_HEADER,
  WORKSPACE_HEADER,
  clientHeaderValue,
  workspaceHeaderValue as encodeWorkspace,
} from "@ellmgate-ai/sdk/handshake"
import { REQUEST_ID_HEADER, uuidV7 } from "@ellmgate-ai/sdk/request-id"
import { z } from "zod"

export { WORKSPACE_HEADER }
export const ERROR_CODE_HEADER = "x-ellmgate-error-code"
export const API_PREFIX = "/api/v1"

const DEVELOPMENT_VERSION = "0.0.0-dev"

const DataEnvelope = z.object({ data: z.unknown() })

export function engineDataOf(body: unknown): unknown {
  const parsed = DataEnvelope.safeParse(body)
  return parsed.success ? parsed.data.data : undefined
}

export interface EngineTarget {
  readonly baseUrl: string
  readonly authHeader: string | undefined
  readonly directory: string
}

export function extensionVersion(): string {
  return typeof EXTENSION_VERSION === "string" && EXTENSION_VERSION.length > 0 ? EXTENSION_VERSION : DEVELOPMENT_VERSION
}

export function clientHeader(): string {
  return clientHeaderValue({ type: "vscode", version: extensionVersion() })
}

export function engineEndpoint(target: Omit<EngineTarget, "directory">): EngineEndpoint {
  return {
    baseUrl: target.baseUrl,
    clientHeader: clientHeader(),
    headers: target.authHeader ? { Authorization: target.authHeader } : {},
  }
}

export function workspaceHeaderValue(directory: string): string {
  if (directory.length === 0) throw new Error("The workspace folder is not set.")
  return encodeWorkspace(directory)
}

export function engineUrl(target: Pick<EngineTarget, "baseUrl">, path: string, query?: Record<string, string>): string {
  const search = query ? new URLSearchParams(query).toString() : ""
  return `${target.baseUrl.replace(/\/+$/, "")}${API_PREFIX}${path}${search ? `?${search}` : ""}`
}

export function engineHeaders(target: EngineTarget, extra: Record<string, string> = {}): Record<string, string> {
  const authorization: Record<string, string> = target.authHeader ? { Authorization: target.authHeader } : {}
  return {
    ...extra,
    ...authorization,
    [CLIENT_HEADER]: clientHeader(),
    [REQUEST_ID_HEADER]: uuidV7(),
    [WORKSPACE_HEADER]: workspaceHeaderValue(target.directory),
  }
}

export function engineHeadersWithoutWorkspace(
  target: Omit<EngineTarget, "directory">,
  extra: Record<string, string> = {},
): Record<string, string> {
  const authorization: Record<string, string> = target.authHeader ? { Authorization: target.authHeader } : {}
  return { ...extra, ...authorization, [CLIENT_HEADER]: clientHeader(), [REQUEST_ID_HEADER]: uuidV7() }
}

export function refusalOf(status: number, body: unknown): EngineErrorBody | null {
  return engineErrorOf(status, body)
}

export function refusalMessage(status: number, body: unknown, fallback: string): string {
  return refusalOf(status, body)?.message ?? fallback
}

export class EngineRefusalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message)
  }

  static from(status: number, body: unknown, fallback: string): EngineRefusalError {
    const refusal = refusalOf(status, body)
    return new EngineRefusalError(status, refusal?.code, refusal?.message ?? fallback)
  }
}
