export const SIDECAR_USER = "ellmgate"

export function basicCredential(secret: string): string {
  return `Basic ${btoa(`${SIDECAR_USER}:${secret}`)}`
}

function headersWithCredential(source: HeadersInit | undefined, secret: string | null): Headers {
  const headers = new Headers(source)
  if (secret) headers.append("Authorization", basicCredential(secret))
  return headers
}

export function withSidecarAuth(
  transport: typeof globalThis.fetch,
  secret: () => string | null,
): typeof globalThis.fetch {
  return (input, init) => {
    if (input instanceof Request) {
      return transport(new Request(input, { headers: headersWithCredential(input.headers, secret()) }))
    }
    return transport(input, { ...init, headers: headersWithCredential(init?.headers, secret()) })
  }
}
