type FetchFn = typeof globalThis.fetch

export function targetUrlOf(input: RequestInfo | URL): string {
  if (input instanceof URL) return input.href
  return typeof input === "string" ? input : input.url
}

export function routeSecureRequests(nativeFetch: FetchFn, secureFetch: FetchFn): FetchFn {
  return (input, init) => {
    const viaNative = !targetUrlOf(input).startsWith("https://")
    return viaNative ? nativeFetch(input, init) : secureFetch(input, init)
  }
}
