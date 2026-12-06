import { describe, expect, it } from "bun:test"
import z from "zod"
import { DeviceHeartbeat } from "./heartbeat"
import { DeviceAuditBatch } from "./audit-batch"
import { DeviceBootstrap } from "./bootstrap"
import { DeviceConfigEvents } from "./config-events"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"

const FIXTURES = new URL("../../test/fixtures/device-api/", import.meta.url)
const ENGINE_CONFIG_FIXTURES = new URL("../../../engine-config-rs/fixtures/", import.meta.url)

const Case = z.strictObject({ name: z.string(), value: z.unknown() })
const FixtureFile = z.looseObject({ valid: z.array(Case).min(1), invalid: z.array(Case).min(1) })

async function readJson(url: URL): Promise<unknown> {
  return JSON.parse(await Bun.file(url).text())
}

async function fixture(name: string): Promise<z.infer<typeof FixtureFile>> {
  return FixtureFile.parse(await readJson(new URL(name, FIXTURES)))
}

const CONTRACTS: ReadonlyArray<readonly [string, z.ZodType]> = [
  ["heartbeat-request.json", DeviceHeartbeat.Request],
  ["bootstrap-request.json", DeviceBootstrap.Request],
  ["heartbeat-response.json", DeviceHeartbeat.ResponseBody],
  ["audit-batch-accepted.json", DeviceAuditBatch.AcceptedBody],
  ["config-changed-event.json", DeviceConfigEvents.ConfigChanged],
]

describe("device API shared fixtures", () => {
  for (const [file, schema] of CONTRACTS) {
    it(`${file} valid cases parse unchanged`, async () => {
      const cases = await fixture(file)
      for (const testCase of cases.valid) {
        const parsed = schema.safeParse(testCase.value)
        expect({ name: testCase.name, success: parsed.success }).toEqual({ name: testCase.name, success: true })
        expect(parsed.data).toEqual(testCase.value)
      }
    })

    it(`${file} invalid cases are refused`, async () => {
      const cases = await fixture(file)
      for (const testCase of cases.invalid) {
        expect({ name: testCase.name, success: schema.safeParse(testCase.value).success }).toEqual({
          name: testCase.name,
          success: false,
        })
      }
    })
  }
})

describe("DeviceHeartbeat", () => {
  it("names the console route", () => {
    expect(DeviceHeartbeat.PATH).toBe("/api/v1/device/heartbeats")
  })

  it("accepts every first-party client type and nothing else", () => {
    expect(DeviceHeartbeat.AgentType.options).toEqual(["tui", "desktop", "vscode", "webui"])
    for (const retired of ["cli", "web", "integration"]) {
      expect(DeviceHeartbeat.AgentType.safeParse(retired).success).toBe(false)
    }
  })

  it("refuses a version with whitespace or control characters", () => {
    const base = { hostname: "h", agentType: "tui", agentVersion: "1.0.0", sessionCount: 0, uptimeSeconds: 0 }
    expect(DeviceHeartbeat.Request.safeParse(base).success).toBe(true)
    expect(DeviceHeartbeat.Request.safeParse({ ...base, agentVersion: "1.0 \r\n" }).success).toBe(false)
    expect(
      DeviceHeartbeat.Request.safeParse({ ...base, agentVersion: "9".repeat(DeviceHeartbeat.MAX_VERSION_LENGTH + 1) })
        .success,
    ).toBe(false)
  })
})

describe("ManagedConfigV2 bootstrap tenant", () => {
  it("parses the shared bootstrap fixture and refuses console-only tenant fields", async () => {
    const body = z
      .record(z.string(), z.unknown())
      .parse(await readJson(new URL("bootstrap.v2.json", ENGINE_CONFIG_FIXTURES)))
    expect(ManagedConfigV2.BootstrapBody.safeParse(body).success).toBe(true)
    const tenant = ManagedConfigV2.BootstrapTenant.parse(body.tenant)
    for (const extra of [
      { slug: "fixture-org" },
      { entraDirectoryId: "fixture-directory" },
      { consoleIdleTimeoutMinutes: 30 },
      { createdAt: "2027-01-15T08:00:00.000Z" },
    ]) {
      expect(ManagedConfigV2.BootstrapTenant.safeParse({ ...tenant, ...extra }).success).toBe(false)
    }
    expect(ManagedConfigV2.BootstrapTenant.safeParse({ ...tenant, agentSessionAssurance: "trusted" }).success).toBe(
      false,
    )
  })
})
