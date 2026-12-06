import { env } from "#runtime-env"

export function gatewayChatBaseUrl(): string {
  return `${env().GATEWAY_URL}/v1`
}
