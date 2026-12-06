import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export const AGENTS_MD_CONFIG_SOURCE = "agents-md"

const NO_STORE = { "Cache-Control": "no-store" }

export function noStoreJson(data: unknown, status = 200): Response {
  return Response.json({ data }, { status, headers: NO_STORE })
}

export function requireUuidParam(value: string | undefined, label: string): string {
  if (!value || !isUuidString(value)) throw validationError(label, "Must be a UUID")
  return value
}

export function publishAgentsMdChange(tenantId: string): void {
  void ConfigPublisher.publishConfigChanged(tenantId, AGENTS_MD_CONFIG_SOURCE)
}
