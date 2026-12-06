import { describe, expect, test } from "bun:test"
import {
  buildProxyUpdate,
  bypassEntries,
  formFromSettings,
  invalidBypassEntries,
  needsCredentialsAgain,
  proxyRefusalMessage,
  urlProblem,
  type ProxyForm,
} from "./network-proxy-form"

const SAVED = {
  enabled: true,
  url: "http://proxy.corp.example:8080",
  bypass: ["corp.example", "10.0.0.0/8"],
  credentialsConfigured: true,
  shareCredentialsWithTools: false,
  proxyResolvesNames: false,
  updatedAt: "2026-10-25T00:00:00.000Z",
}

function form(patch: Partial<ProxyForm> = {}): ProxyForm {
  return { ...formFromSettings(SAVED), ...patch }
}

describe("network proxy form", () => {
  test("starts from the saved settings with empty credential fields", () => {
    expect(formFromSettings(SAVED)).toEqual({
      enabled: true,
      url: "http://proxy.corp.example:8080",
      bypassText: "corp.example\n10.0.0.0/8",
      username: "",
      password: "",
      removeCredentials: false,
      shareCredentialsWithTools: false,
      proxyResolvesNames: false,
    })
  })

  test("sends the choice to let the proxy resolve names this device cannot", () => {
    expect(buildProxyUpdate(form({ proxyResolvesNames: true }), SAVED)).toMatchObject({
      ok: true,
      body: { proxyResolvesNames: true },
    })
    expect(formFromSettings({ ...SAVED, proxyResolvesNames: true }).proxyResolvesNames).toBe(true)
  })

  test("sends the choice to share credentials with agent tools", () => {
    expect(buildProxyUpdate(form({ shareCredentialsWithTools: true }), SAVED)).toMatchObject({
      ok: true,
      body: { shareCredentialsWithTools: true },
    })
  })

  test("reads bypass entries one per line or comma separated", () => {
    expect(bypassEntries(" corp.example , 10.0.0.0/8\n\n<local>\n")).toEqual(["corp.example", "10.0.0.0/8", "<local>"])
  })

  test("names the bypass entries the engine would refuse", () => {
    expect(invalidBypassEntries("corp.example\n*\nhost:8443\n10.0.0.0/8")).toEqual(["*", "host:8443"])
  })

  test("explains a bad proxy URL with fixed text", () => {
    expect(urlProblem("http://proxy.corp:8080", true)).toBeNull()
    expect(urlProblem("", false)).toBeNull()
    expect(urlProblem("", true)).toBe("Enter the proxy URL.")
    expect(urlProblem("socks5://proxy:1080", true)).toBe("Use an http:// or https:// proxy URL.")
    expect(urlProblem("http://user:pw@proxy:8080", true)).toBe(
      "Put the user name and password in the credential fields, not in the URL.",
    )
    expect(urlProblem("http://proxy:8080/proxy.pac", true)).toBe(
      "Enter only the proxy scheme, host and port. PAC files are not supported.",
    )
  })

  test("keeps saved credentials when the credential fields are left empty", () => {
    expect(buildProxyUpdate(form(), SAVED)).toEqual({
      ok: true,
      body: {
        enabled: true,
        url: "http://proxy.corp.example:8080",
        bypass: ["corp.example", "10.0.0.0/8"],
        shareCredentialsWithTools: false,
        proxyResolvesNames: false,
      },
    })
  })

  test("replaces credentials when both fields are filled", () => {
    expect(buildProxyUpdate(form({ username: "svc", password: "secret" }), SAVED)).toMatchObject({
      ok: true,
      body: { credentials: { username: "svc", password: "secret" } },
    })
  })

  test("clears credentials on request", () => {
    expect(buildProxyUpdate(form({ removeCredentials: true }), SAVED)).toMatchObject({
      ok: true,
      body: { credentials: null },
    })
  })

  test("refuses half-filled credentials", () => {
    expect(buildProxyUpdate(form({ username: "svc" }), SAVED)).toEqual({
      ok: false,
      message: "Enter both the user name and the password, or leave both empty.",
    })
  })

  test("asks for the credentials again when the proxy URL changes", () => {
    const changed = form({ url: "http://other-proxy.example:3128" })
    expect(needsCredentialsAgain(changed, SAVED)).toBe(true)
    expect(buildProxyUpdate(changed, SAVED)).toEqual({
      ok: false,
      message: "Enter the proxy credentials again, or remove them, when you change the proxy URL.",
    })
    expect(needsCredentialsAgain({ ...changed, removeCredentials: true }, SAVED)).toBe(false)
    expect(needsCredentialsAgain({ ...changed, username: "svc", password: "secret" }, SAVED)).toBe(false)
    expect(needsCredentialsAgain(form({ url: "HTTP://Proxy.Corp.Example:8080/" }), SAVED)).toBe(false)
  })

  test("refuses invalid input with the shared schema before sending", () => {
    expect(buildProxyUpdate(form({ bypassText: "*" }), SAVED)).toEqual({
      ok: false,
      message: "Fix the bypass entries the engine cannot use: *",
    })
    expect(buildProxyUpdate(form({ url: "ftp://proxy" }), SAVED)).toEqual({
      ok: false,
      message: "Use an http:// or https:// proxy URL.",
    })
  })

  test("allows switching the proxy off without a URL", () => {
    const unsaved = { ...SAVED, enabled: false, url: null, bypass: [], credentialsConfigured: false }
    expect(buildProxyUpdate({ ...formFromSettings(unsaved), url: "" }, unsaved)).toEqual({
      ok: true,
      body: { enabled: false, url: null, bypass: [], shareCredentialsWithTools: false, proxyResolvesNames: false },
    })
  })

  test("maps the console's refusal codes to fixed text and never shows server text", () => {
    expect(proxyRefusalMessage({ error: "x", code: "proxy_credentials_required" })).toBe(
      "Enter the proxy credentials again, or remove them, when you change the proxy URL.",
    )
    expect(proxyRefusalMessage({ error: "url: Proxy URL is not valid (scheme)" })).toBeNull()
  })
})
