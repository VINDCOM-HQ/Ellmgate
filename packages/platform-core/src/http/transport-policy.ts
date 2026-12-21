export type TransportEnvironment = Readonly<Record<string, string | undefined>>

export function transportEnvironment(): TransportEnvironment {
  return typeof process === "undefined" ? {} : process.env
}

export function developmentTransport(env: TransportEnvironment = transportEnvironment()): boolean {
  return env.ELLMGATE_ENV === "development" && env.NODE_ENV !== "production"
}

export function requireHttpTransport(raw: string, env: TransportEnvironment = transportEnvironment()): URL {
  if (!developmentTransport(env) && env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new Error("TLS certificate verification cannot be disabled outside explicit development mode.")
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("Network endpoint must be a valid HTTPS URL.")
  }
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && developmentTransport(env)))
  ) {
    throw new Error("Network endpoint requires HTTPS outside explicit development mode.")
  }
  return url
}
