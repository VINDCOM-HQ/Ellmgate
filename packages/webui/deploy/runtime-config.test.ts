import { describe, expect, it } from "bun:test"
import { runInNewContext } from "node:vm"
import { WebuiSettings } from "../src/config/runtime-settings"
import { WebuiNginx } from "./nginx-conf"
import { WebuiRuntimeConfig } from "./runtime-config"
import { WebuiCsp } from "../src/config/content-security-policy"

const ENV = {
  VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example",
  VITE_ELLMGATE_ADMIN_CONSOLE_URL: "https://console.corp.example",
  VITE_ELLMGATE_SSO_PROVIDER: "entra",
  VITE_ELLMGATE_SSO_CLIENT_ID: "webui-client",
  VITE_ELLMGATE_SSO_TENANT_ID: "contoso",
  VITE_ELLMGATE_WEBUI_APP_NAME: "Corp Chat",
  ELLMGATE_WEBUI_HSTS: "always",
  PATH: "/usr/bin",
  GATEWAY_TO_CONSOLE_TOKEN: "must-never-reach-the-browser",
}

function evaluate(script: string): Record<string, unknown> {
  const scope: Record<string, unknown> = {}
  runInNewContext(script, scope)
  const config = scope[WebuiSettings.GLOBAL]
  if (typeof config !== "object" || config === null) throw new Error("the script set no config")
  return config as Record<string, unknown>
}

describe("WebuiRuntimeConfig.values", () => {
  it("keeps only the WebUI settings that are set, trimmed", () => {
    const values = WebuiRuntimeConfig.values({
      ...ENV,
      VITE_ELLMGATE_SSO_SCOPES: "   ",
      VITE_ELLMGATE_SSO_DOMAIN: " d ",
    })
    expect(values).toEqual({
      VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example",
      VITE_ELLMGATE_ADMIN_CONSOLE_URL: "https://console.corp.example",
      VITE_ELLMGATE_SSO_PROVIDER: "entra",
      VITE_ELLMGATE_SSO_CLIENT_ID: "webui-client",
      VITE_ELLMGATE_SSO_TENANT_ID: "contoso",
      VITE_ELLMGATE_SSO_DOMAIN: "d",
      VITE_ELLMGATE_WEBUI_APP_NAME: "Corp Chat",
    })
  })
})

describe("development loopback flag", () => {
  const LOCAL = { ...ENV, VITE_ELLMGATE_GATEWAY_URL: "http://127.0.0.1:8787", VITE_ELLMGATE_ALLOW_LOCAL_HTTP: " true " }

  it("never reaches the container's runtime config", () => {
    expect(WebuiRuntimeConfig.values(LOCAL)).not.toHaveProperty(WebuiSettings.LOOPBACK_HTTP_KEY)
    expect(WebuiRuntimeConfig.script(WebuiRuntimeConfig.values(LOCAL))).not.toContain(WebuiSettings.LOOPBACK_HTTP_KEY)
  })

  it("reaches the dev server's runtime config, so the setting the page reads holds it", () => {
    const config = evaluate(WebuiRuntimeConfig.script(WebuiRuntimeConfig.developmentValues(LOCAL)))
    expect(config[WebuiSettings.LOOPBACK_HTTP_KEY]).toBe("true")
    expect(config.VITE_ELLMGATE_GATEWAY_URL).toBe("http://127.0.0.1:8787")
    const sources = { runtime: config as WebuiSettings.Values, build: {} }
    expect(WebuiSettings.read(WebuiSettings.LOOPBACK_HTTP_KEY, sources)).toBe("true")
    expect(WebuiSettings.allowsLoopbackHttp(sources)).toBe(import.meta.env.DEV === true)
  })

  it("is left out unless it is exactly true", () => {
    for (const value of [undefined, "", "1", "yes", "TRUE", "false"]) {
      const env = { ...ENV, VITE_ELLMGATE_ALLOW_LOCAL_HTTP: value }
      expect(WebuiRuntimeConfig.developmentValues(env)).toEqual(WebuiRuntimeConfig.values(env))
    }
  })

  it("is served only by the dev server, never by a build or the container", async () => {
    const viteConfig = await Bun.file(new URL("../vite.config.ts", import.meta.url)).text()
    const container = await Bun.file(new URL("./container-start.ts", import.meta.url)).text()
    expect(viteConfig).toContain("WebuiRuntimeConfig.script(WebuiRuntimeConfig.developmentValues(resolved.env))")
    expect(viteConfig.match(/developmentValues/g)?.length).toBe(1)
    expect(viteConfig.indexOf("developmentValues")).toBeGreaterThan(viteConfig.indexOf('apply: "serve"'))
    expect(container).not.toContain("developmentValues")
  })
})

describe("WebuiRuntimeConfig.script", () => {
  it("sets a frozen config the WebUI reads before it boots", () => {
    const config = evaluate(WebuiRuntimeConfig.script(WebuiRuntimeConfig.values(ENV)))
    expect(config.VITE_ELLMGATE_GATEWAY_URL).toBe("https://gateway.corp.example")
    expect(Object.isFrozen(config)).toBe(true)
  })

  it("never carries a server secret or an unrelated variable", () => {
    const script = WebuiRuntimeConfig.script(WebuiRuntimeConfig.values(ENV))
    expect(script).not.toContain("must-never-reach-the-browser")
    expect(script).not.toContain("PATH")
  })

  it("encodes values as data, so quotes and script tags cannot break out", () => {
    const hostile = '"; alert(1); "</script><script>'
    const config = evaluate(WebuiRuntimeConfig.script({ VITE_ELLMGATE_WEBUI_APP_NAME: hostile }))
    expect(config.VITE_ELLMGATE_WEBUI_APP_NAME).toBe(hostile)
    expect(WebuiRuntimeConfig.script({ VITE_ELLMGATE_WEBUI_APP_NAME: hostile })).not.toContain("</script")
  })
})

describe("WebuiRuntimeConfig.validate", () => {
  it("accepts a complete environment", () => {
    expect(() => WebuiRuntimeConfig.validate(ENV)).not.toThrow()
  })

  it("refuses an environment without a gateway URL", () => {
    expect(() => WebuiRuntimeConfig.validate({})).toThrow(WebuiNginx.GatewayUrlRequired)
  })

  it("refuses a gateway URL that is not https", () => {
    expect(() => WebuiRuntimeConfig.validate({ VITE_ELLMGATE_GATEWAY_URL: "http://gateway.corp.example" })).toThrow(
      WebuiCsp.InvalidOrigin,
    )
  })

  it("refuses an unknown HSTS mode", () => {
    expect(() => WebuiRuntimeConfig.validate({ ...ENV, ELLMGATE_WEBUI_HSTS: "maybe" })).toThrow(
      WebuiNginx.InvalidHstsMode,
    )
  })
})
