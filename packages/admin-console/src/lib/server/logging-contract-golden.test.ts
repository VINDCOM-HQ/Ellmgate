import { describe, expect, it } from "bun:test"
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { LoggingSettings } from "@vindcom/platform-core/schemas/logging-settings"
import { buildTrustedIssuers, TrustedIssuersResponse } from "./gateway-trusted-issuers"

const SHARED_FIXTURE = new URL("../../../../engine-config-rs/fixtures/managed-config.v2.json", import.meta.url)
const ENGINE_GOLDEN = new URL("../../../../engine-config-rs/fixtures/console-logging.golden.json", import.meta.url)
const GATEWAY_GOLDEN = new URL(
  "../../../../gateway/src/trusted_issuers/fixtures/console-logging.golden.json",
  import.meta.url,
)
const WRITE = process.env.ELLMGATE_WRITE_LOGGING_GOLDEN === "1"

const LOCAL_KEY = { kty: "RSA", n: "AQAB", e: "AQAB", alg: "RS256", use: "sig", kid: "local-1" }

const SETTINGS: ReadonlyArray<{ name: string; setting: LoggingSettings.Setting | undefined }> = [
  { name: "unset", setting: undefined },
  { name: "default-only", setting: { level: "warn" } },
  {
    name: "component-overrides",
    setting: { level: "info", components: { engine: "debug", netproxy: "error", gateway: "warn" } },
  },
  { name: "debug-with-end", setting: { level: "debug", debugUntil: "2030-01-01T00:00:00.000Z" } },
]

function sharedFixture(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(SHARED_FIXTURE, "utf8"))
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The shared managed config fixture is not an object")
  }
  return Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "logging"))
}

function engineCases() {
  const base = sharedFixture()
  return SETTINGS.map(({ name, setting }) => {
    const managed = setting ? LoggingSettings.managedFor(setting) : undefined
    return {
      name,
      expectedEngineLevel: LoggingSettings.clientLevel(managed, "engine", 0) ?? null,
      config: managed ? { ...base, logging: managed } : base,
    }
  })
}

function gatewayCases() {
  return SETTINGS.map(({ name, setting }) => {
    const logging = setting ? LoggingSettings.gatewayFor(setting) : undefined
    const document = buildTrustedIssuers({
      localIssuer: "https://console.example.com",
      localJwks: { keys: [LOCAL_KEY] },
      identityProvider: null,
      absoluteTimeoutHours: 24,
      idpSuppliesAuthTime: false,
      ...(logging ? { logging } : {}),
      warn: () => {},
    })
    return {
      name,
      expectedLevel: logging?.level ?? null,
      expectedDebugUntil: logging?.debugUntil ?? null,
      document,
    }
  })
}

function checkGolden(url: URL, golden: { cases: unknown[] }): void {
  if (WRITE) writeFileSync(fileURLToPath(url), `${JSON.stringify(golden, null, 2)}\n`)
  expect(JSON.parse(readFileSync(url, "utf8"))).toEqual(JSON.parse(JSON.stringify(golden)))
}

describe("console logging golden fixtures for the Rust engine and gateway", () => {
  it("every engine case is a valid managed config v2 body and matches the committed golden", () => {
    const cases = engineCases()
    for (const entry of cases) {
      expect({ name: entry.name, success: ManagedConfigV2.parse(entry.config).success }).toEqual({
        name: entry.name,
        success: true,
      })
    }
    expect(cases.map((entry) => entry.expectedEngineLevel)).toEqual([null, "warn", "debug", "debug"])
    checkGolden(ENGINE_GOLDEN, { cases })
  })

  it("every gateway case is a valid trusted-issuers document and matches the committed golden", () => {
    const cases = gatewayCases()
    for (const entry of cases) {
      expect({ name: entry.name, success: TrustedIssuersResponse.safeParse(entry.document).success }).toEqual({
        name: entry.name,
        success: true,
      })
    }
    expect(cases.map((entry) => entry.expectedLevel)).toEqual([null, "warn", "warn", "debug"])
    expect(cases.map((entry) => entry.expectedDebugUntil)).toEqual([null, null, null, "2030-01-01T00:00:00.000Z"])
    const revisions = cases.map((entry) => entry.document.revision)
    expect(new Set(revisions).size).toBe(3)
    expect(revisions[1]).toBe(revisions[2] ?? "")
    checkGolden(GATEWAY_GOLDEN, { cases })
  })
})
