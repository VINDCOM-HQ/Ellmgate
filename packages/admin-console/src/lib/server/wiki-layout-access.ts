import { License } from "@vindcom/platform-core/schemas/license"
import { WIKI_ENTITLEMENT_DENY_MESSAGE, wikiFeatureAllowed } from "./wiki-entitlement"

export type WikiLayoutAccess =
  | { kind: "redirect_login" }
  | { kind: "deny_entitlement"; message: string }
  | { kind: "allow" }

export function decideWikiLayoutAccess(input: {
  hasSession: boolean
  tenantId: string | null | undefined
  features: License.Features
}): WikiLayoutAccess {
  if (!input.hasSession || !input.tenantId) {
    return { kind: "redirect_login" }
  }
  if (!wikiFeatureAllowed(input.features)) {
    return { kind: "deny_entitlement", message: WIKI_ENTITLEMENT_DENY_MESSAGE }
  }
  return { kind: "allow" }
}

export function wikiLoginRedirectTarget(pathname: string, search: string): string {
  const returnUrl = `${pathname}${search}`
  return `/login?returnUrl=${encodeURIComponent(returnUrl)}`
}
