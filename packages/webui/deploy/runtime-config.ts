import { WebuiCsp } from "../src/config/content-security-policy"
import { WebuiSettings } from "../src/config/runtime-settings"
import { WebuiNginx } from "./nginx-conf"

export namespace WebuiRuntimeConfig {
  export type Values = Partial<Record<WebuiSettings.Key, string>>

  export function values(env: WebuiCsp.BuildEnv): Values {
    const entries = WebuiSettings.KEYS.map((key) => [key, (env[key] ?? "").trim()] as const).filter(
      ([, value]) => value.length > 0,
    )
    return Object.fromEntries(entries)
  }

  function scriptSafeJson(data: Values): string {
    return JSON.stringify(data)
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll(" ", "\\u2028")
      .replaceAll(" ", "\\u2029")
  }

  export function script(data: Values): string {
    return `globalThis[${JSON.stringify(WebuiSettings.GLOBAL)}] = Object.freeze(${scriptSafeJson(data)});\n`
  }

  export function validate(env: WebuiCsp.BuildEnv): void {
    if (!(env.VITE_ELLMGATE_GATEWAY_URL ?? "").trim()) throw new WebuiNginx.GatewayUrlRequired()
    WebuiCsp.connectOrigins(env)
    WebuiNginx.hstsMode(env)
  }
}
