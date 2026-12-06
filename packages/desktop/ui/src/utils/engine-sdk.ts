import { connectEngine, type EngineApi } from "@ellmgate-ai/sdk"

export type EngineFetch = (input: string, init?: RequestInit) => Promise<Response>

export type EngineEndpointInput = {
  readonly baseUrl: string
  readonly fetch: EngineFetch
  readonly directory?: string
}

export type EngineReply = {
  readonly status: number
  readonly data: unknown
  readonly error: unknown
  readonly errorCodeHeader: string | null
}

const ERROR_CODE_HEADER = "x-ellmgate-error-code"

type SdkResult = { readonly data?: unknown; readonly error?: unknown; readonly response?: Response }

export function engineBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "")
}

async function forward(fetcher: EngineFetch, request: Request): Promise<Response> {
  const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text()
  return fetcher(request.url, {
    method: request.method,
    headers: Object.fromEntries(request.headers.entries()),
    body: text.length > 0 ? text : undefined,
    signal: request.signal,
  })
}

export function sdkFetch(fetcher: EngineFetch): typeof fetch {
  const send = (input: RequestInfo | URL, init?: RequestInit) =>
    forward(fetcher, input instanceof Request ? input : new Request(input, init))
  return send as typeof fetch
}

export function engineApi(input: EngineEndpointInput): EngineApi {
  return connectEngine({
    baseUrl: engineBaseUrl(input.baseUrl),
    fetch: sdkFetch(input.fetch),
    workspace: input.directory,
  })
}

export async function engineReply(call: () => Promise<SdkResult>): Promise<EngineReply | null> {
  try {
    const result = await call()
    if (!result.response) return null
    return {
      status: result.response.status,
      data: result.data,
      error: result.error,
      errorCodeHeader: result.response.headers.get(ERROR_CODE_HEADER),
    }
  } catch {
    return null
  }
}
