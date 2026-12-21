import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

type Service = { environment?: string[] | Record<string, string>; command?: string[]; volumes?: unknown[] }
type Compose = { services: Record<string, Service> }

function compose(path: string): Compose {
  return Bun.YAML.parse(readFileSync(resolve(import.meta.dir, "../..", path), "utf8")) as Compose
}

function environment(service: Service): Record<string, string> {
  const env = service.environment ?? {}
  return Array.isArray(env)
    ? Object.fromEntries(env.map((value) => [value.slice(0, value.indexOf("=")), value.slice(value.indexOf("=") + 1)]))
    : env
}

describe("production Compose transport", () => {
  it("configures encrypted application, storage, metrics and search links in the base deployment", () => {
    const { services } = compose("docker-compose.yml")
    const console = environment(services["admin-console"]!)
    const gateway = environment(services.gateway!)
    const webui = environment(services.webui!)
    expect(console.DATABASE_URL).toContain("sslmode=verify-full")
    expect(console.POSTGRES_TLS_CA_FILE).toBeTruthy()
    expect(console.TLS_CERT).not.toBe("${TLS_CERT:-}")
    expect(gateway.GATEWAY_DATABASE_URL).toContain("sslmode=verify-full")
    expect(gateway.GATEWAY_REDIS_URL).toStartWith("rediss://")
    expect(gateway.GATEWAY_ADMIN_CONSOLE_URL).not.toContain("http://")
    expect(gateway.GATEWAY_TLS_CERT_FILE).toBeTruthy()
    expect(gateway.GATEWAY_METRICS_TLS_CERT_FILE).toBeTruthy()
    expect(gateway.GATEWAY_WEB_SEARCH_URL).not.toContain("http://")
    expect(webui.ELLMGATE_WEBUI_TLS_CERT_FILE).toBeTruthy()
    const redis = services.redis!.command!
    expect(redis[redis.indexOf("--port") + 1]).toBe("0")
    expect(services.postgres!.command).toContain("ssl=on")
    expect(environment(services.searxng!).GRANIAN_SSL_CERTIFICATE).toBeTruthy()
  })
})
