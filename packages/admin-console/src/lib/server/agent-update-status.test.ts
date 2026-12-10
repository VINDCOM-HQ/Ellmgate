import { describe, expect, it } from "bun:test"
import { EngineContract } from "@vindcom/platform-core/config/engine-contract"
import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import {
  REQUIRED_ENGINE_CONTRACT,
  SUPPORTED_ENGINE_CONTRACT,
  agentUpdateStatus,
  consoleBaseline,
  gatewayUpdateStatus,
  reportedVersion,
  type AgentConfigReport,
} from "./agent-update-status"

const BASELINE = consoleBaseline("1.1.0")
const C = REQUIRED_ENGINE_CONTRACT

const report = (overrides: Partial<AgentConfigReport> = {}): AgentConfigReport => ({
  agentType: "tui",
  configStatus: null,
  configContract: null,
  engineVersion: null,
  agentVersion: null,
  ...overrides,
})

const rate = (overrides: Partial<AgentConfigReport> = {}) => agentUpdateStatus(report(overrides), BASELINE)

describe("consoleBaseline", () => {
  it("requires and supports the contract the managed config carries", () => {
    expect(REQUIRED_ENGINE_CONTRACT).toBe(EngineContract.CURRENT)
    expect(SUPPORTED_ENGINE_CONTRACT).toBe(EngineContract.CURRENT)
    expect(REQUIRED_ENGINE_CONTRACT).toBe(ManagedConfigV2.ENGINE_CONTRACT)
  })

  it("keeps a SemVer console version and drops anything else", () => {
    expect(consoleBaseline("1.1.0").version).toBe("1.1.0")
    expect(consoleBaseline("1.1.0-dev.202612090000").version).toBe("1.1.0-dev.202612090000")
    expect(consoleBaseline("not a version").version).toBeNull()
  })

  it("defaults to the running console's version", () => {
    expect(consoleBaseline().requiredContract).toBe(REQUIRED_ENGINE_CONTRACT)
  })
})

describe("agentUpdateStatus", () => {
  it.each(["engine_update_required", "config_format_unsupported"])(
    "is Update required when the client reports %s",
    (configStatus) => {
      expect(rate({ configStatus, configContract: C, engineVersion: "1.1.0" })).toBe("update_required")
    },
  )

  it("fails closed to Update required on a stored refusal it does not recognise", () => {
    expect(rate({ configStatus: "something_new", configContract: C })).toBe("update_required")
  })

  it("is Console update required when the client asks for a newer contract than the console supports", () => {
    expect(rate({ configContract: SUPPORTED_ENGINE_CONTRACT + 1, engineVersion: "1.1.0" })).toBe(
      "console_update_required",
    )
    expect(rate({ configContract: SUPPORTED_ENGINE_CONTRACT + 1, configStatus: "config_format_unsupported" })).toBe(
      "console_update_required",
    )
  })

  it("is Console update required when the client is newer than the console", () => {
    expect(rate({ configContract: C, engineVersion: "1.1.1" })).toBe("console_update_required")
    expect(rate({ configContract: C, engineVersion: "1.2.0" })).toBe("console_update_required")
  })

  it("is Console update required when the console recorded content from this client it could not read", () => {
    expect(rate({ configContract: C, engineVersion: "1.1.0", consoleSignal: true })).toBe("console_update_required")
  })

  it("is Update available for a compatible client older than the console", () => {
    expect(rate({ configContract: C, engineVersion: "1.0.4" })).toBe("update_available")
    expect(rate({ configContract: C, engineVersion: "1.1.0-beta.2" })).toBe("update_available")
    expect(rate({ agentType: "webui", configContract: null, engineVersion: "1.0.0" })).toBe("update_available")
  })

  it("is Update required for an older app that reports no policy contract and so cannot read the current policy", () => {
    expect(rate({ configContract: null, engineVersion: "1.0.0" })).toBe("update_required")
    expect(rate({ agentType: "vscode", configContract: null, agentVersion: "1.0.2" })).toBe("update_required")
  })

  it("is Update required for a client below the required contract even before it refuses the policy", () => {
    expect(rate({ configContract: C - 1, engineVersion: "1.1.0" })).toBe("update_required")
    expect(
      agentUpdateStatus(report({ configContract: 2 }), {
        ...BASELINE,
        version: null,
        requiredContract: 3,
        supportedContract: 3,
      }),
    ).toBe("update_required")
  })

  it("is Up to date at the console's version and contract", () => {
    expect(rate({ configContract: C, engineVersion: "1.1.0" })).toBe("up_to_date")
    expect(rate({ configContract: C, engineVersion: "1.1.0+local" })).toBe("up_to_date")
    expect(rate({ configContract: C })).toBe("up_to_date")
    expect(rate({ engineVersion: "1.1.0" })).toBe("up_to_date")
  })

  it("is Unknown when the client reported neither a contract nor a readable version", () => {
    expect(rate()).toBe("unknown")
    expect(rate({ engineVersion: "garbage", agentVersion: "also garbage" })).toBe("unknown")
  })

  it("compares the engine version first and the interface version only when the engine sent none", () => {
    expect(reportedVersion({ engineVersion: "1.0.0", agentVersion: "1.2.0" })).toBe("1.0.0")
    expect(reportedVersion({ engineVersion: null, agentVersion: "1.2.0" })).toBe("1.2.0")
    expect(rate({ configContract: C, agentVersion: "1.0.0" })).toBe("update_available")
  })

  it("skips the version comparison when the console's own version is not SemVer", () => {
    const unversioned = consoleBaseline("local")
    expect(agentUpdateStatus(report({ configContract: C, engineVersion: "9.0.0" }), unversioned)).toBe("up_to_date")
    expect(agentUpdateStatus(report({ engineVersion: "9.0.0" }), unversioned)).toBe("unknown")
  })

  it.each(["tui", "desktop", "vscode", "webui", "cli"])("rates %s clients", (agentType) => {
    expect(rate({ agentType, configContract: C, engineVersion: "1.1.0" })).toBe("up_to_date")
  })

  it("does not rate integration registrations, which run no engine", () => {
    expect(rate({ agentType: "integration" })).toBeNull()
    expect(rate({ agentType: "integration", configStatus: "engine_update_required" })).toBeNull()
  })
})

describe("gatewayUpdateStatus", () => {
  it("flags a gateway older or newer than the console", () => {
    expect(gatewayUpdateStatus("1.0.9", BASELINE)).toBe("update_available")
    expect(gatewayUpdateStatus("1.2.0", BASELINE)).toBe("console_update_required")
    expect(gatewayUpdateStatus("1.1.0", BASELINE)).toBe("up_to_date")
    expect(gatewayUpdateStatus("1.1.0+local", BASELINE)).toBe("up_to_date")
  })

  it("is Unknown without a comparable version", () => {
    expect(gatewayUpdateStatus(null, BASELINE)).toBe("unknown")
    expect(gatewayUpdateStatus("dev", BASELINE)).toBe("unknown")
    expect(gatewayUpdateStatus("1.1.0", consoleBaseline("local"))).toBe("unknown")
  })
})
