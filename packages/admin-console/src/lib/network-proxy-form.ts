import { NetworkProxy } from "@vindcom/platform-core/schemas/network-proxy"

export type ProxyForm = {
  readonly enabled: boolean
  readonly url: string
  readonly bypassText: string
  readonly username: string
  readonly password: string
  readonly removeCredentials: boolean
  readonly shareCredentialsWithTools: boolean
  readonly proxyResolvesNames: boolean
}

export type ProxyUpdateResult =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly message: string }

const URL_MESSAGES: Record<NetworkProxy.UrlErrorCode, string> = {
  invalid: "Enter a valid proxy URL, for example http://proxy.example.com:8080.",
  scheme: "Use an http:// or https:// proxy URL.",
  userinfo: "Put the user name and password in the credential fields, not in the URL.",
  path: "Enter only the proxy scheme, host and port. PAC files are not supported.",
  query: "Enter only the proxy scheme, host and port.",
  fragment: "Enter only the proxy scheme, host and port.",
  port: "Enter a proxy port between 1 and 65535.",
  length: "The proxy URL is too long.",
}

export function formFromSettings(settings: NetworkProxy.Settings): ProxyForm {
  return {
    enabled: settings.enabled,
    url: settings.url ?? "",
    bypassText: settings.bypass.join("\n"),
    username: "",
    password: "",
    removeCredentials: false,
    shareCredentialsWithTools: settings.shareCredentialsWithTools,
    proxyResolvesNames: settings.proxyResolvesNames,
  }
}

export function bypassEntries(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
}

export function invalidBypassEntries(text: string): string[] {
  return bypassEntries(text).filter((entry) => !NetworkProxy.canonicaliseBypassEntry(entry).ok)
}

export function urlProblem(url: string, enabled: boolean): string | null {
  if (url.trim() === "") return enabled ? "Enter the proxy URL." : null
  const result = NetworkProxy.canonicaliseUrl(url)
  return result.ok ? null : URL_MESSAGES[result.error]
}

function canonicalUrl(url: string): string | null {
  const result = NetworkProxy.canonicaliseUrl(url)
  return result.ok ? result.value : null
}

function enteringCredentials(form: ProxyForm): boolean {
  return form.username !== "" || form.password !== ""
}

export function needsCredentialsAgain(form: ProxyForm, settings: NetworkProxy.Settings): boolean {
  if (!settings.credentialsConfigured || form.removeCredentials || enteringCredentials(form)) return false
  return canonicalUrl(form.url) !== settings.url
}

function credentials(form: ProxyForm): { username: string; password: string } | null | undefined {
  if (form.removeCredentials) return null
  if (!enteringCredentials(form)) return undefined
  return { username: form.username, password: form.password }
}

export function buildProxyUpdate(form: ProxyForm, settings: NetworkProxy.Settings): ProxyUpdateResult {
  const problem = urlProblem(form.url, form.enabled)
  if (problem) return { ok: false, message: problem }
  const invalid = invalidBypassEntries(form.bypassText)
  if (invalid.length > 0) {
    return { ok: false, message: `Fix the bypass entries the engine cannot use: ${invalid.join(", ")}` }
  }
  if (!form.removeCredentials && enteringCredentials(form) && (form.username === "" || form.password === "")) {
    return { ok: false, message: "Enter both the user name and the password, or leave both empty." }
  }
  if (needsCredentialsAgain(form, settings)) {
    return { ok: false, message: "Enter the proxy credentials again, or remove them, when you change the proxy URL." }
  }
  const candidate = {
    enabled: form.enabled,
    url: form.url.trim() === "" ? null : form.url,
    bypass: bypassEntries(form.bypassText),
    shareCredentialsWithTools: form.shareCredentialsWithTools,
    proxyResolvesNames: form.proxyResolvesNames,
    ...(credentials(form) === undefined ? {} : { credentials: credentials(form) }),
  }
  const parsed = NetworkProxy.Update.safeParse(candidate)
  if (!parsed.success) return { ok: false, message: "Check the proxy URL, bypass list and credentials." }
  return { ok: true, body: parsed.data }
}

const REFUSAL_TEXT: Record<NetworkProxy.ErrorCode, string> = {
  proxy_credentials_required: "Enter the proxy credentials again, or remove them, when you change the proxy URL.",
}

export function proxyRefusalMessage(body: unknown): string | null {
  const parsed = NetworkProxy.Refusal.safeParse(body)
  return parsed.success ? REFUSAL_TEXT[parsed.data.code] : null
}
