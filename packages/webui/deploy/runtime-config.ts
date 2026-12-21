import { WebuiCsp } from "../src/config/content-security-policy"
import { WebuiSettings } from "../src/config/runtime-settings"
import { WebuiNginx } from "./nginx-conf"

export namespace WebuiRuntimeConfig {
  export type Values = Partial<Record<WebuiSettings.Key, string>>

  export type DevelopmentValues = Values & Partial<Record<typeof WebuiSettings.LOOPBACK_HTTP_KEY, string>>

  export function values(env: WebuiCsp.BuildEnv): Values {
    const entries = WebuiSettings.KEYS.map((key) => [key, (env[key] ?? "").trim()] as const).filter(
      ([, value]) => value.length > 0,
    )
    return Object.fromEntries(entries)
  }

  export function developmentValues(env: WebuiCsp.BuildEnv): DevelopmentValues {
    const loopback = (env[WebuiSettings.LOOPBACK_HTTP_KEY] ?? "").trim()
    return loopback === "true" ? { ...values(env), [WebuiSettings.LOOPBACK_HTTP_KEY]: loopback } : values(env)
  }

  function scriptSafeJson(data: DevelopmentValues): string {
    return JSON.stringify(data)
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll(" ", "\\u2028")
      .replaceAll(" ", "\\u2029")
  }

  export function script(data: DevelopmentValues): string {
    return `globalThis[${JSON.stringify(WebuiSettings.GLOBAL)}] = Object.freeze(${scriptSafeJson(data)});\n`
  }

  export function validate(env: WebuiCsp.BuildEnv): void {
    if (!(env.VITE_ELLMGATE_GATEWAY_URL ?? "").trim()) throw new WebuiNginx.GatewayUrlRequired()
    WebuiCsp.connectOrigins(env)
    WebuiNginx.hstsMode(env)
  }
}
