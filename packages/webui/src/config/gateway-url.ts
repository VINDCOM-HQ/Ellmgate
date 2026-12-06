import { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { WebuiSettings } from "./runtime-settings"

export class GatewayUrlMissingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "GatewayUrlMissingError"
  }
}

export interface GatewayUrlPolicy {
  readonly allowLoopbackHttp: boolean
}

export function parseGatewayUrl(raw: unknown, policy: GatewayUrlPolicy): string {
  if (typeof raw !== "string") {
    throw new GatewayUrlMissingError(
      "VITE_ELLMGATE_GATEWAY_URL is not set. WebUI requires the Rust inference gateway — " +
        "set it in the WebUI container's environment.",
    )
  }
  const trimmed = raw.trim().replace(/\/$/, "")
  if (trimmed.length === 0) {
    throw new GatewayUrlMissingError(
      "VITE_ELLMGATE_GATEWAY_URL is empty. WebUI requires the Rust inference gateway — " +
        "set the env var to the gateway's base URL.",
    )
  }
  if (!AuthMode.isSecureUrl(trimmed, policy.allowLoopbackHttp)) {
    throw new GatewayUrlMissingError(
      "VITE_ELLMGATE_GATEWAY_URL must be an https URL without credentials " +
        "(http is accepted only for a loopback address in development).",
    )
  }
  return trimmed
}

let cached: string | null = null

export function getGatewayUrl(): string {
  if (cached === null)
    cached = parseGatewayUrl(WebuiSettings.read("VITE_ELLMGATE_GATEWAY_URL"), {
      allowLoopbackHttp: import.meta.env.DEV === true,
    })
  return cached
}
