import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"
import {
  FIRST_PARTY_BROWSER_CLIENT_IDS,
  GatewayDevicePolicy,
  NATIVE_CLIENT_IDS,
  collidesWithReserved,
  enterpriseWebuiStatus,
  gatewayDevicePolicy,
} from "./gateway-device-policy"
import { buildTrustedIssuers, TrustedIssuersResponse } from "./gateway-trusted-issuers"
import { DEFAULT_USER_KEY_POLICY } from "./enrollment/user-key-policy"

const FIXTURE = path.join(
  import.meta.dir,
  "../../../../platform-core/test/fixtures/enrollment/gateway-device-policy.json",
)

const Case = z.object({ name: z.string(), value: z.unknown() })
const Mode = z.enum(["off", "report", "enforce"])
const ModeCase = z.object({ name: z.string(), value: z.unknown(), mode: Mode })
const ConsoleCase = z.object({
  name: z.string(),
  mode: Mode,
  attestationMaxAgeHours: z.number(),
  devicePolicy: z.unknown(),
})
const Fixture = z.object({
  valid: z.array(Case),
  invalid: z.array(Case),
  modes: z.array(ModeCase),
  console: z.array(ConsoleCase),
})
const fixture = Fixture.parse(JSON.parse(readFileSync(FIXTURE, "utf8")))

function policyIn(mode: z.infer<typeof Mode>, attestationMaxAgeHours = 24) {
  return {
    ...DEFAULT_USER_KEY_POLICY,
    requireEnrolledDeviceMode: mode,
    attestationMaxAgeHours,
  }
}

const PUBLIC_KEY = { kty: "RSA", n: "modulus-a", e: "AQAB", alg: "RS256", use: "sig", kid: "kid-a" }

function build(devicePolicy?: GatewayDevicePolicy | null) {
  return buildTrustedIssuers({
    localIssuer: "https://console.example.com",
    localJwks: { keys: [PUBLIC_KEY] },
    identityProvider: null,
    absoluteTimeoutHours: 24,
    idpSuppliesAuthTime: false,
    warn: () => {},
    ...(devicePolicy === undefined ? {} : { devicePolicy }),
  })
}

describe("GatewayDevicePolicy wire contract", () => {
  for (const testCase of fixture.valid) {
    it(`accepts ${testCase.name}`, () => {
      expect(GatewayDevicePolicy.safeParse(testCase.value).success).toBe(true)
    })
  }
  for (const testCase of fixture.invalid) {
    it(`refuses ${testCase.name}`, () => {
      expect(GatewayDevicePolicy.safeParse(testCase.value).success).toBe(false)
    })
  }
  for (const testCase of fixture.modes) {
    it(`selects ${testCase.mode}: ${testCase.name}`, () => {
      expect(GatewayDevicePolicy.parse(testCase.value).mode).toBe(testCase.mode)
    })
  }
  for (const testCase of fixture.console) {
    it(`emits the shared shape: ${testCase.name}`, () => {
      expect(gatewayDevicePolicy(policyIn(testCase.mode, testCase.attestationMaxAgeHours))).toEqual(
        testCase.devicePolicy as GatewayDevicePolicy | null,
      )
    })
  }
})

describe("buildTrustedIssuers — document parity across modes", () => {
  it("off is byte-identical to a document built without any device policy", () => {
    expect(JSON.stringify(build(gatewayDevicePolicy(policyIn("off"))))).toBe(JSON.stringify(build()))
  })

  it("enforce sends mode enforce", () => {
    const enforced = build(gatewayDevicePolicy(policyIn("enforce")))
    expect(enforced.devicePolicy?.mode).toBe("enforce")
    expect(TrustedIssuersResponse.safeParse(enforced).success).toBe(true)
  })

  it("report sends mode report and moves the revision", () => {
    const reported = build(gatewayDevicePolicy(policyIn("report")))
    expect(reported.devicePolicy?.mode).toBe("report")
    expect(reported.revision).not.toBe(build(gatewayDevicePolicy(policyIn("enforce"))).revision)
    expect(TrustedIssuersResponse.safeParse(reported).success).toBe(true)
  })
})

const LOCAL = [
  { issuer: "local", clientId: "ellmgate-console" },
  { issuer: "local", clientId: "ellmgate-console-chat" },
  { issuer: "local", clientId: "ellmgate-webui" },
]

describe("gatewayDevicePolicy", () => {
  it("publishes nothing while the requirement is off", () => {
    expect(gatewayDevicePolicy(DEFAULT_USER_KEY_POLICY)).toBeNull()
  })

  it("publishes the requirement, the attestation window and the console-issued browser exemptions when on", () => {
    const policy = gatewayDevicePolicy(policyIn("enforce", 12))
    expect(policy).toEqual({ mode: "enforce", attestationMaxAgeHours: 12, exemptClients: LOCAL })
  })

  it("exempts exactly the console's own chat clients and the Community WebUI client", () => {
    expect([...FIRST_PARTY_BROWSER_CLIENT_IDS]).toEqual(["ellmgate-console", "ellmgate-console-chat", "ellmgate-webui"])
    expect(FIRST_PARTY_BROWSER_CLIENT_IDS).not.toContain("ellmgate-tui")
  })
})

describe("buildTrustedIssuers — device policy", () => {
  it("omits the member and keeps the revision unchanged while the requirement is off", () => {
    const legacy = build()
    const off = build(null)
    expect("devicePolicy" in off).toBe(false)
    expect(off.revision).toBe(legacy.revision)
  })

  it("carries the signed device policy and folds it into the revision when on", () => {
    const policy = gatewayDevicePolicy(policyIn("enforce"))
    const on = build(policy)
    expect(on.devicePolicy).toEqual(policy ?? undefined)
    expect(on.revision).not.toBe(build(null).revision)
    expect(TrustedIssuersResponse.safeParse(on).success).toBe(true)
  })
})

describe("gatewayDevicePolicy — Enterprise SSO WebUI", () => {
  const sso = {
    provider: "entra",
    adminClientId: "admin-app",
    agentClientIds: ["agent-app"],
    additionalAudiences: ["api-audience"],
    enabled: true,
    webuiClientId: "webui-spa",
  }
  const on = policyIn("enforce")

  it("exempts the dedicated WebUI client id for the enterprise issuer only", () => {
    expect(gatewayDevicePolicy(on, sso)?.exemptClients).toEqual([
      ...LOCAL,
      { issuer: "enterprise", clientId: "webui-spa" },
    ])
    expect(enterpriseWebuiStatus(sso)).toBe("exempt")
  })

  it("exempts a Google Workspace WebUI client on the console issuer, which issues its exchanged tokens", () => {
    const google = { ...sso, provider: "google", additionalAudiences: [] }
    const exempt = gatewayDevicePolicy(on, google)?.exemptClients ?? []
    expect(exempt).toContainEqual({ issuer: "local", clientId: "webui-spa" })
    expect(exempt).not.toContainEqual({ issuer: "enterprise", clientId: "webui-spa" })
    expect(enterpriseWebuiStatus(google)).toBe("exempt")
  })

  it("never exempts a WebUI client id shared, in any letter case, with the console, an agent, an audience or a Community client", () => {
    for (const webuiClientId of [
      "admin-app",
      "AGENT-APP",
      "api-audience",
      "Ellmgate-TUI",
      "ellmgate-webui",
      "ellmgate-console",
    ]) {
      const shared = { ...sso, webuiClientId }
      expect(gatewayDevicePolicy(on, shared)?.exemptClients).toEqual(LOCAL)
      expect(enterpriseWebuiStatus(shared)).toBe("missing")
    }
  })

  it("omits the WebUI client id when it is not set or SSO is off", () => {
    expect(gatewayDevicePolicy(on, { ...sso, webuiClientId: null })?.exemptClients).toEqual(LOCAL)
    expect(enterpriseWebuiStatus({ ...sso, webuiClientId: null })).toBe("missing")
    expect(gatewayDevicePolicy(on, { ...sso, enabled: false })?.exemptClients).toEqual(LOCAL)
    expect(enterpriseWebuiStatus({ ...sso, enabled: false })).toBe("not_configured")
    expect(enterpriseWebuiStatus(null)).toBe("not_configured")
  })

  it("lists the native clients and the reserved first-party ids", () => {
    expect([...NATIVE_CLIENT_IDS].sort()).toEqual(["ellmgate-desktop", "ellmgate-tui", "ellmgate-vscode"])
    expect(collidesWithReserved(" ELLMGATE-CONSOLE-CHAT ")).toBe(true)
    expect(collidesWithReserved("webui-spa")).toBe(false)
  })
})
