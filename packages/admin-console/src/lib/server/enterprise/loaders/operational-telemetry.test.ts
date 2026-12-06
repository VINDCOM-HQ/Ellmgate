import { describe, expect, it } from "bun:test"
import { UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { OperationalTelemetryConsoleModule } from "@vindcom/platform-core/enterprise-contracts/operational-telemetry"
import { LICENSE_REQUIRED_CODE, EnterpriseEditionRequired } from "../errors.ts"
import {
  OPERATIONAL_TELEMETRY_SPECIFIER,
  OPERATIONAL_TELEMETRY_UNAVAILABLE_MESSAGE,
  optionalOperationalTelemetry,
  requiredOperationalTelemetry,
} from "./operational-telemetry.ts"

function failingWith(cause: unknown): () => Promise<OperationalTelemetryConsoleModule> {
  return async () => {
    throw new EnterpriseEditionRequired({ cause })
  }
}

async function refusal(load: () => Promise<unknown>): Promise<unknown> {
  try {
    await load()
  } catch (error) {
    return error
  }
  throw new Error("expected the load to fail")
}

const telemetry = {} as OperationalTelemetryConsoleModule

describe("optionalOperationalTelemetry", () => {
  it("returns the module when it loads", async () => {
    expect(await optionalOperationalTelemetry(async () => telemetry)()).toBe(telemetry)
  })

  it.each([
    [
      "a Bun resolve failure for the package",
      { code: "ERR_MODULE_NOT_FOUND", specifier: OPERATIONAL_TELEMETRY_SPECIFIER },
    ],
    ["the optional-enterprise build stub", new Error(UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE)],
  ])("returns null when the Enterprise package is absent (%s)", async (_label, cause) => {
    expect(await optionalOperationalTelemetry(failingWith(cause))()).toBeNull()
  })

  it.each([
    ["a syntax error in the installed module", new SyntaxError("Unexpected token")],
    ["a runtime error while the module initialises", new Error("boom")],
  ])("answers 503 for %s", async (_label, cause) => {
    const error = await refusal(optionalOperationalTelemetry(failingWith(cause)))
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(503)
    expect((error as ApiError).message).toBe(OPERATIONAL_TELEMETRY_UNAVAILABLE_MESSAGE)
  })

  it("answers 503 for an unexpected failure that is not an edition error", async () => {
    const error = await refusal(
      optionalOperationalTelemetry(async () => {
        throw new TypeError("not a function")
      }),
    )
    expect((error as ApiError).status).toBe(503)
  })
})

describe("requiredOperationalTelemetry", () => {
  it("returns the installed module", async () => {
    expect(await requiredOperationalTelemetry(async () => telemetry)()).toBe(telemetry)
  })

  it("refuses with license_required when the module is absent", async () => {
    const error = await refusal(requiredOperationalTelemetry(async () => null))
    expect(error).toBeInstanceOf(EnterpriseEditionRequired)
    expect((error as ApiError).status).toBe(403)
    expect((error as ApiError).code).toBe(LICENSE_REQUIRED_CODE)
  })
})
