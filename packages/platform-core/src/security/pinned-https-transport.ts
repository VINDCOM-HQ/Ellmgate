type TlsMinVersion = "TLSv1.3" | "TLSv1.2" | "TLSv1.1" | "TLSv1"

export interface PinnedTransportTlsOptions {
  readonly minVersion?: TlsMinVersion
  readonly rejectUnauthorized?: boolean
}

export interface PinnedConnection {
  readonly hostname: string
  readonly address: string
  readonly family: 4 | 6
}

export interface PinnedTransportRequest {
  readonly url: string
  readonly init: Omit<RequestInit, "redirect">
  readonly connection?: PinnedConnection
  readonly tls: PinnedTransportTlsOptions
}

export type PinnedTransport = (request: PinnedTransportRequest) => Promise<Response>

export class PinnedTransportUnavailableError extends Error {}

export type PinnedLookupCallback = (
  error: Error | null,
  result?: string | ReadonlyArray<{ address: string; family: number }>,
  family?: number,
) => void

export type PinnedLookup = (
  hostname: string,
  options: { readonly all?: boolean } | undefined,
  callback: PinnedLookupCallback,
) => void

interface NodeIncomingMessage {
  readonly statusCode?: number
  readonly statusMessage?: string
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  on(event: "data", listener: (chunk: Uint8Array) => void): void
  on(event: "end", listener: () => void): void
  on(event: "error", listener: (error: Error) => void): void
  pause(): void
  resume(): void
  destroy(): void
}

interface NodeClientRequest {
  on(event: "error", listener: (error: Error) => void): void
  end(chunk?: Uint8Array): void
  destroy(error?: Error): void
}

interface NodeHttpsAgent {
  destroy(): void
}

interface NodeAgentOptions extends PinnedTransportTlsOptions {
  readonly keepAlive: boolean
  readonly maxSockets: number
  readonly lookup?: PinnedLookup
}

interface NodeRequestOptions {
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly agent: NodeHttpsAgent
  readonly lookup?: PinnedLookup
}

interface NodeHttpsModule {
  Agent: new (options: NodeAgentOptions) => NodeHttpsAgent
  request(url: string, options: NodeRequestOptions, callback: (message: NodeIncomingMessage) => void): NodeClientRequest
}

const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304])
const IDENTITY_ENCODING = "identity"
const UNEXPECTED_HOSTNAME_MESSAGE = "Pinned outbound request attempted to resolve an unexpected host name"

export function createPinnedLookup(connection: PinnedConnection): PinnedLookup {
  return (hostname, options, callback) => {
    if (hostname.toLowerCase() !== connection.hostname.toLowerCase()) {
      callback(new Error(UNEXPECTED_HOSTNAME_MESSAGE))
      return
    }
    if (options?.all === true) {
      callback(null, [{ address: connection.address, family: connection.family }])
      return
    }
    callback(null, connection.address, connection.family)
  }
}

function isNodeHttpsModule(value: unknown): value is NodeHttpsModule {
  if (typeof value !== "object" || value === null) return false
  const candidate = value as { request?: unknown; Agent?: unknown }
  return typeof candidate.request === "function" && typeof candidate.Agent === "function"
}

function loadHttpsModule(): NodeHttpsModule {
  const runtime = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process
  const builtin = runtime?.getBuiltinModule?.("https")
  if (!isNodeHttpsModule(builtin)) {
    throw new PinnedTransportUnavailableError("Pinned outbound requests require a runtime that provides node:https")
  }
  return builtin
}

type PinnedRequestBody = RequestInit["body"]

async function encodeBody(
  body: PinnedRequestBody,
): Promise<{ readonly bytes?: Uint8Array; readonly contentType: string | null }> {
  if (body === null || body === undefined) return { contentType: null }
  const encoded = new Response(body)
  const buffer = await encoded.arrayBuffer()
  return { bytes: new Uint8Array(buffer), contentType: encoded.headers.get("content-type") }
}

function buildRequestHeaders(
  init: Omit<RequestInit, "redirect">,
  contentType: string | null,
  contentLength: number | undefined,
): Record<string, string> {
  const headers = new Headers(init.headers)
  if (contentType !== null && !headers.has("content-type")) {
    headers.set("content-type", contentType)
  }
  if (contentLength !== undefined) {
    headers.set("content-length", String(contentLength))
  }
  if (!headers.has("accept-encoding")) {
    headers.set("accept-encoding", IDENTITY_ENCODING)
  }
  return Object.fromEntries(headers.entries())
}

function buildResponseHeaders(message: NodeIncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(message.headers)) {
    if (value === undefined) continue
    if (typeof value === "string") {
      headers.append(name, value)
      continue
    }
    for (const entry of value) {
      headers.append(name, entry)
    }
  }
  return headers
}

interface PinnedResponseBody {
  readonly stream: ReadableStream<Uint8Array>
  readonly abort: (reason: unknown) => void
}

function buildResponseBody(message: NodeIncomingMessage, release: () => void): PinnedResponseBody {
  let finished = false
  let failStream: (reason: unknown) => void = () => undefined
  const finish = (action: () => void): void => {
    if (finished) return
    finished = true
    release()
    action()
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      failStream = (reason) => controller.error(reason)
      message.on("data", (chunk) => {
        if (finished) return
        controller.enqueue(new Uint8Array(chunk))
        if ((controller.desiredSize ?? 1) <= 0) {
          message.pause()
        }
      })
      message.on("end", () => finish(() => controller.close()))
      message.on("error", (error) => finish(() => controller.error(error)))
    },
    pull() {
      message.resume()
    },
    cancel() {
      finish(() => message.destroy())
    },
  })

  const abort = (reason: unknown): void =>
    finish(() => {
      failStream(reason)
      message.destroy()
    })

  return { stream, abort }
}

export const pinnedHttpsTransport: PinnedTransport = async ({ url, init, connection, tls }) => {
  const https = loadHttpsModule()
  const { bytes, contentType } = await encodeBody(init.body)
  const headers = buildRequestHeaders(init, contentType, bytes?.byteLength)
  const pinnedLookup = connection === undefined ? undefined : createPinnedLookup(connection)
  const agent = new https.Agent({
    ...tls,
    keepAlive: false,
    maxSockets: 1,
    ...(pinnedLookup === undefined ? {} : { lookup: pinnedLookup }),
  })

  return await new Promise<Response>((resolve, reject) => {
    let settled = false
    let abortBody: ((reason: unknown) => void) | null = null

    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      agent.destroy()
      reject(error)
    }

    const requestOptions: NodeRequestOptions = {
      method: init.method ?? "GET",
      headers,
      agent,
      ...(pinnedLookup === undefined ? {} : { lookup: pinnedLookup }),
    }

    const request = https.request(url, requestOptions, (message) => {
      if (settled) {
        message.destroy()
        return
      }
      settled = true
      const status = message.statusCode ?? 502
      const nullBody = NULL_BODY_STATUSES.has(status)
      if (nullBody) {
        message.resume()
        agent.destroy()
      }
      const body = nullBody ? null : buildResponseBody(message, () => agent.destroy())
      abortBody = body === null ? null : body.abort
      resolve(
        new Response(body === null ? null : body.stream, {
          status,
          statusText: message.statusMessage ?? "",
          headers: buildResponseHeaders(message),
        }),
      )
    })

    request.on("error", fail)

    const signal = init.signal
    if (signal) {
      if (signal.aborted) {
        request.destroy()
        fail(signal.reason)
        return
      }
      signal.addEventListener(
        "abort",
        () => {
          abortBody?.(signal.reason)
          request.destroy()
          fail(signal.reason)
        },
        { once: true },
      )
    }

    request.end(bytes)
  })
}
