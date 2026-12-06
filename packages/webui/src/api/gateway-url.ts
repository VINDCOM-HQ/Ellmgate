const GATEWAY_API_PREFIX = "/api/v1/"

export class GatewayPathError extends Error {
  constructor() {
    super("Refused a gateway request outside the gateway API")
    this.name = "GatewayPathError"
  }
}

function hasUnsafeShape(path: string): boolean {
  return !path.startsWith(GATEWAY_API_PREFIX) || path.startsWith("//") || path.includes("\\")
}

export function resolveGatewayUrl(base: string, path: string): string {
  if (hasUnsafeShape(path)) throw new GatewayPathError()
  const trimmedBase = base.replace(/\/+$/, "")
  const gateway = new URL(`${trimmedBase}/`)
  const resolved = new URL(`${trimmedBase}${path}`)
  const apiRoot = `${gateway.pathname.replace(/\/$/, "")}${GATEWAY_API_PREFIX}`
  if (resolved.origin !== gateway.origin) throw new GatewayPathError()
  if (!resolved.pathname.startsWith(apiRoot)) throw new GatewayPathError()
  return resolved.toString()
}
