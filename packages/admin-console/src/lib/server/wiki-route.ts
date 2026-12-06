import { error, fail, redirect, type ActionFailure } from "@sveltejs/kit"
import type {
  HiveMindActionEvent,
  HiveMindActionResult,
  HiveMindConsoleModule,
  HiveMindPageEvent,
  HiveMindWikiLayoutData,
} from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAuth } from "#lib/server/auth.ts"
import { loadHiveMindConsole } from "#lib/server/enterprise-loader.ts"
import { rethrowAsEnterprisePageError } from "#lib/server/enterprise-page-refusal.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { WIKI_FEATURE, WIKI_FEATURE_LABEL } from "#lib/server/wiki-entitlement.ts"

type WikiRouteEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
}

type WikiLoadEvent = WikiRouteEvent & {
  parent(): Promise<HiveMindWikiLayoutData>
}

type ActionPayload = Record<string, unknown>

function isServerStatus(status: number): boolean {
  return status >= 500 && status <= 599
}

function rethrowAsHttpError(cause: unknown): never {
  if (cause instanceof ApiError && isServerStatus(cause.status)) {
    error(cause.status, cause.message, cause.code === undefined ? {} : { code: cause.code })
  }
  return rethrowAsEnterprisePageError(cause, WIKI_FEATURE_LABEL)
}

export async function loadWikiHiveMind(): Promise<HiveMindConsoleModule> {
  try {
    return await loadHiveMindConsole()
  } catch (cause) {
    return rethrowAsHttpError(cause)
  }
}

export function toHiveMindPageEvent(event: WikiLoadEvent): HiveMindPageEvent {
  return {
    request: event.request,
    url: event.url,
    params: event.params,
    parent: async () => {
      const layout = await event.parent()
      return {
        tenantId: layout.tenantId,
        isAdmin: layout.isAdmin,
        hiveMindEntitled: layout.hiveMindEntitled,
        courierConfigured: layout.courierConfigured,
      }
    },
  }
}

export function toHiveMindActionEvent(event: WikiRouteEvent): HiveMindActionEvent {
  return { request: event.request, url: event.url, params: event.params }
}

export async function loadWikiPage<T>(
  event: WikiLoadEvent,
  run: (hiveMind: HiveMindConsoleModule, pageEvent: HiveMindPageEvent) => Promise<T>,
): Promise<T> {
  const hiveMind = await requireWikiAction(event)
  try {
    return await run(hiveMind, toHiveMindPageEvent(event))
  } catch (cause) {
    return rethrowAsHttpError(cause)
  }
}

export async function requireWikiAction(event: { readonly request: Request }): Promise<HiveMindConsoleModule> {
  try {
    const auth = await requireAuth(event.request)
    const hiveMind = await loadHiveMindConsole()
    await requireLicenseFeature(auth.tenantId, WIKI_FEATURE)
    return hiveMind
  } catch (cause) {
    return rethrowAsHttpError(cause)
  }
}

export function settleWikiAction<Success extends ActionPayload, Failure extends ActionPayload>(
  result: HiveMindActionResult<Success, Failure>,
): Success | ActionFailure<Failure> {
  if (result.kind === "success") return result.data
  if (result.kind === "redirect") redirect(result.status, result.location)
  return fail(result.status, result.data)
}

export async function runWikiAction<Success extends ActionPayload, Failure extends ActionPayload>(
  event: WikiRouteEvent,
  pick: (
    hiveMind: HiveMindConsoleModule,
  ) => (event: HiveMindActionEvent) => Promise<HiveMindActionResult<Success, Failure>>,
): Promise<Success | ActionFailure<Failure>> {
  const hiveMind = await requireWikiAction(event)
  try {
    return settleWikiAction(await pick(hiveMind)(toHiveMindActionEvent(event)))
  } catch (cause) {
    return rethrowAsHttpError(cause)
  }
}
