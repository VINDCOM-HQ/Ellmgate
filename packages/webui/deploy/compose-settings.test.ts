import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { WebuiSettings } from "../src/config/runtime-settings"
import { WebuiCsp } from "../src/config/content-security-policy"
import { WebuiNginx } from "./nginx-conf"

const REPO_ROOT = join(import.meta.dir, "..", "..", "..")
const CONTAINER_SETTINGS = [...WebuiSettings.KEYS, WebuiCsp.EXTRA_CONNECT_SRC, WebuiNginx.HSTS_SETTING].sort()
const TRANSPORT_SETTINGS = [
  "ELLMGATE_ENV",
  WebuiNginx.TLS_CERT_SETTING,
  WebuiNginx.TLS_KEY_SETTING,
  WebuiNginx.TLS_HEALTH_NAME_SETTING,
  WebuiNginx.TLS_HEALTH_CA_SETTING,
]

function composeWebuiSettings(): string[] {
  const compose = Bun.YAML.parse(readFileSync(join(REPO_ROOT, "docker-compose.yml"), "utf8")) as {
    services?: Record<string, { environment?: readonly string[] }>
  }
  return (compose.services?.webui?.environment ?? []).map((entry) => entry.split("=")[0] ?? "").sort()
}

function envExampleKeys(): Set<string> {
  const text = readFileSync(join(REPO_ROOT, ".env.example"), "utf8")
  return new Set(text.split(/\r?\n/).flatMap((line) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1] ?? []))
}

describe("the WebUI container's settings", () => {
  it("are exactly the variables the Compose webui service passes in", () => {
    expect(composeWebuiSettings()).toEqual([...CONTAINER_SETTINGS, ...TRANSPORT_SETTINGS].sort())
  })

  it("are each documented in .env.example", () => {
    const documented = envExampleKeys()
    expect(CONTAINER_SETTINGS.filter((name) => !documented.has(name))).toEqual([])
  })
})
