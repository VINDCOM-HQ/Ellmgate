import type {
  ConsoleExtensionMethod,
  ConsoleExtensionsModule,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { handleError } from "#lib/server/api-utils.ts"
import { loadOptionalConsoleExtensions } from "#lib/server/enterprise/loaders/console-extensions.ts"

export type ExtensionEndpointEvent = {
  readonly request: Request
  readonly url: URL
}

type ExtensionsLoader = () => Promise<ConsoleExtensionsModule | null>

const METHODS: readonly ConsoleExtensionMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"]

function isMethod(value: string): value is ConsoleExtensionMethod {
  return METHODS.some((method) => method === value)
}

function notFound(): Response {
  return new Response("Not Found", { status: 404 })
}

function methodNotAllowed(allowed: readonly string[]): Response {
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: allowed.join(", ") } })
}

export async function serveExtensionEndpoint(
  event: ExtensionEndpointEvent,
  loadExtensions: ExtensionsLoader = loadOptionalConsoleExtensions,
): Promise<Response> {
  try {
    const extensions = await loadExtensions()
    const endpoint = extensions?.endpoint(event.url.pathname) ?? null
    if (endpoint === null) return notFound()
    const method = event.request.method === "HEAD" ? "GET" : event.request.method
    const handler = isMethod(method) ? endpoint.handlers[method] : undefined
    if (handler === undefined) return methodNotAllowed(METHODS.filter((name) => endpoint.handlers[name] !== undefined))
    return await handler({ request: event.request, url: event.url, params: endpoint.params })
  } catch (e) {
    return handleError(e)
  }
}
