import { error, fail, redirect, type ActionFailure } from "@sveltejs/kit"
import type {
  ConsoleExtensionPageRoute,
  ConsoleExtensionsModule,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"
import { requireAuth, type AuthContext } from "#lib/server/auth.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { consoleExtensionAuth } from "#lib/server/enterprise/hosts/console-extension-auth.ts"
import { loadOptionalConsoleExtensions } from "#lib/server/enterprise/loaders/console-extensions.ts"
import { refuseEnterpriseFeature, rethrowAsEnterprisePageError } from "#lib/server/enterprise-page-refusal.ts"
import { getEffectiveLicenseContext, requireLicenseFeature } from "#lib/server/license-features.ts"

export const EXTENSION_ACTION_PARAM = "op"

export type ExtensionRouteEvent = {
  readonly request: Request
  readonly url: URL
}

export type ExtensionPageData = Record<string, unknown> & {
  readonly extensionView: string | null
  readonly featureLabel: string
}

type ActionPayload = Record<string, unknown>

type ExtensionsLoader = () => Promise<ConsoleExtensionsModule | null>

type Resolved =
  | { readonly kind: "route"; readonly route: ConsoleExtensionPageRoute }
  | { readonly kind: "absent"; readonly label: string }

function isServerStatus(status: number): boolean {
  return status >= 500 && status <= 599
}

function rethrowAsHttpError(cause: unknown, label: string): never {
  if (cause instanceof ApiError && isServerStatus(cause.status)) {
    error(cause.status, cause.message, cause.code === undefined ? {} : { code: cause.code })
  }
  return rethrowAsEnterprisePageError(cause, label)
}

export function extensionLoginRedirectTarget(pathname: string, search: string): string {
  return `/login?returnUrl=${encodeURIComponent(`${pathname}${search}`)}`
}

function notFound(): never {
  error(404, "Not Found")
}

async function resolve(url: URL, loadExtensions: ExtensionsLoader): Promise<Resolved> {
  const extensions = await loadExtensions()
  const route = extensions?.page(url) ?? null
  if (route !== null) return { kind: "route", route }
  const nav = License.enterpriseNavRouteFor(url.pathname)
  if (nav === null || extensions !== null) notFound()
  return { kind: "absent", label: License.featureLabelOf(nav.feature) }
}

export async function requireExtensionViewer(event: ExtensionRouteEvent): Promise<AuthContext> {
  try {
    return await requireAuth(event.request)
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 401) {
      redirect(302, extensionLoginRedirectTarget(event.url.pathname, event.url.search))
    }
    if (cause instanceof ApiError) error(cause.status, { message: cause.message, code: cause.code })
    throw cause
  }
}

export async function requireExtensionLicence(auth: AuthContext, route: ConsoleExtensionPageRoute): Promise<void> {
  const feature = License.featureFlagKeyOf(route.feature)
  const ctx = await getEffectiveLicenseContext(auth.tenantId)
  if (feature === null) refuseEnterpriseFeature("needs_enterprise", route.label)
  if (!License.hasFeature(ctx.features, feature)) refuseEnterpriseFeature(ctx.featureAccess[feature], route.label)
}

export async function loadExtensionPage(
  event: ExtensionRouteEvent,
  loadExtensions: ExtensionsLoader = loadOptionalConsoleExtensions,
): Promise<ExtensionPageData> {
  const resolved = await resolve(event.url, loadExtensions)
  const auth = await requireExtensionViewer(event)
  if (resolved.kind === "absent") rethrowAsEnterprisePageError(new EnterpriseEditionRequired(), resolved.label)
  const { route } = resolved
  await requireExtensionLicence(auth, route)
  if (route.redirectTo !== null) redirect(308, route.redirectTo)
  try {
    const data = await route.load({
      request: event.request,
      url: event.url,
      params: route.params,
      auth: consoleExtensionAuth.remember(auth),
    })
    return { ...data, extensionView: route.view, featureLabel: route.label }
  } catch (cause) {
    return rethrowAsHttpError(cause, route.label)
  }
}

export async function runExtensionAction(
  event: ExtensionRouteEvent,
  loadExtensions: ExtensionsLoader = loadOptionalConsoleExtensions,
): Promise<ActionPayload | ActionFailure<ActionPayload>> {
  const resolved = await resolve(event.url, loadExtensions)
  const label = resolved.kind === "route" ? resolved.route.label : resolved.label
  try {
    const auth = await requireAuth(event.request)
    if (resolved.kind === "absent") throw new EnterpriseEditionRequired()
    const { route } = resolved
    const feature = License.featureFlagKeyOf(route.feature)
    if (feature === null) throw new EnterpriseEditionRequired()
    await requireLicenseFeature(auth.tenantId, feature)
    const name = event.url.searchParams.get(EXTENSION_ACTION_PARAM) ?? ""
    const result = await route.action(name, {
      request: event.request,
      url: event.url,
      params: route.params,
      auth: consoleExtensionAuth.remember(auth),
    })
    if (result.kind === "success") return result.data
    if (result.kind === "redirect") redirect(result.status, result.location)
    return fail(result.status, result.data)
  } catch (cause) {
    return rethrowAsHttpError(cause, label)
  }
}
