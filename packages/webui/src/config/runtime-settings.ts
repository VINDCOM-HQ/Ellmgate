export namespace WebuiSettings {
  export const GLOBAL = "__ELLMGATE_WEBUI_CONFIG__"

  export const LOOPBACK_HTTP_KEY = "VITE_ELLMGATE_ALLOW_LOCAL_HTTP"

  export const KEYS = [
    "VITE_ELLMGATE_GATEWAY_URL",
    "VITE_ELLMGATE_ADMIN_CONSOLE_URL",
    "VITE_ELLMGATE_SSO_PROVIDER",
    "VITE_ELLMGATE_SSO_CLIENT_ID",
    "VITE_ELLMGATE_SSO_TENANT_ID",
    "VITE_ELLMGATE_SSO_DOMAIN",
    "VITE_ELLMGATE_SSO_DISCOVERY_URL",
    "VITE_ELLMGATE_SSO_SCOPES",
    "VITE_ELLMGATE_REDIRECT_URI",
    "VITE_ELLMGATE_WEBUI_USE_ADMIN_MODEL",
    "VITE_ELLMGATE_WEBUI_APP_NAME",
    "VITE_ELLMGATE_WEBUI_APP_PRODUCT_NAME",
    "VITE_ELLMGATE_WEBUI_APP_TAGLINE",
  ] as const

  export type Key = (typeof KEYS)[number]

  export type Values = Readonly<Partial<Record<string, string>>>

  export interface Sources {
    readonly runtime: Values | undefined
    readonly build: Values
  }

  function isValues(value: unknown): value is Values {
    return typeof value === "object" && value !== null && !Array.isArray(value)
  }

  export function runtimeFrom(scope: Readonly<Record<string, unknown>>): Values | undefined {
    const value = scope[GLOBAL]
    return isValues(value) ? value : undefined
  }

  function defaultSources(): Sources {
    return {
      runtime: runtimeFrom(globalThis as unknown as Record<string, unknown>),
      build: import.meta.env as unknown as Values,
    }
  }

  export function allowsLoopbackHttp(sources: Sources = defaultSources()): boolean {
    return import.meta.env.DEV === true && read(LOOPBACK_HTTP_KEY, sources) === "true"
  }

  export function read(key: Key | typeof LOOPBACK_HTTP_KEY, sources: Sources = defaultSources()): string | undefined {
    const value = (sources.runtime ?? sources.build)[key]
    return typeof value === "string" ? value : undefined
  }
}
