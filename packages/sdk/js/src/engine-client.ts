import { createClient } from "./generated/client/client.gen.js"
import type { Config as TransportOptions } from "./generated/client/types.gen.js"
import { EngineApi } from "./generated/sdk.gen.js"
import {
  CLIENT_HEADER,
  DEFAULT_CLIENT,
  EngineClientIdentity,
  EngineClientType,
  WORKSPACE_HEADER,
  clientHeaderValue,
  workspaceHeaderValue,
} from "./handshake.js"
import { REQUEST_ID_HEADER, uuidV7 } from "./request-id.js"

export { EngineApi }

export { CLIENT_HEADER, WORKSPACE_HEADER }
export { DEFAULT_CLIENT, EngineClientIdentity, EngineClientType, clientHeaderValue, workspaceHeaderValue }

export type ConnectEngineOptions = Omit<TransportOptions, "headers"> & {
  workspace?: string
  client?: EngineClientIdentity
  headers?: HeadersInit
}

type FetchInput = Parameters<typeof fetch>[0]
type FetchInit = Parameters<typeof fetch>[1]

const HANDSHAKE_HEADERS: ReadonlySet<string> = new Set([CLIENT_HEADER, WORKSPACE_HEADER, REQUEST_ID_HEADER])

function headerEntries(headers: HeadersInit | undefined): Array<[string, string]> {
  if (headers === undefined) return []
  return [...new Headers(headers).entries()]
}

export function engineHeaders(
  options: Pick<ConnectEngineOptions, "headers" | "workspace" | "client">,
): Record<string, string> {
  const caller = headerEntries(options.headers).filter(([name]) => !HANDSHAKE_HEADERS.has(name.toLowerCase()))
  const workspace: Array<[string, string]> =
    options.workspace === undefined ? [] : [[WORKSPACE_HEADER, workspaceHeaderValue(options.workspace)]]
  return Object.fromEntries([...caller, [CLIENT_HEADER, clientHeaderValue(options.client)], ...workspace])
}

function longLivedFetch(): typeof fetch {
  const send = (input: FetchInput, init?: FetchInit) => {
    const withoutIdleTimeout: RequestInit = Object.assign({}, init, { timeout: false })
    return fetch(input, withoutIdleTimeout)
  }
  return Object.assign(send, fetch)
}

function transportOptions(options: ConnectEngineOptions): TransportOptions {
  const { workspace: _workspace, client: _client, headers: _headers, ...rest } = options
  return { ...rest, headers: engineHeaders(options), fetch: rest.fetch ?? longLivedFetch() }
}

function withRequestId(request: Request): Request {
  request.headers.set(REQUEST_ID_HEADER, uuidV7())
  return request
}

export function connectEngine(options: ConnectEngineOptions = {}): EngineApi {
  const client = createClient(transportOptions(options))
  client.interceptors.request.use(withRequestId)
  return new EngineApi({ client })
}
