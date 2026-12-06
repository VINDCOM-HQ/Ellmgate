import { describe, expect, it } from "bun:test"
import { UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { EvaluationsModule } from "@vindcom/platform-core/enterprise-contracts/evaluations"
import { EnterpriseEditionRequired } from "../errors.ts"
import {
  EVALUATIONS_SPECIFIER,
  EVALUATIONS_UNAVAILABLE_MESSAGE,
  isEvaluationsAbsent,
  requiredEvaluations,
} from "./evaluations.ts"

function failingWith(cause: unknown): () => Promise<EvaluationsModule> {
  return async () => {
    throw new EnterpriseEditionRequired({ cause })
  }
}

function withCode(message: string, code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra })
}

async function refusal(load: () => Promise<EvaluationsModule>): Promise<unknown> {
  try {
    await load()
  } catch (error) {
    return error
  }
  throw new Error("expected the load to fail")
}

describe("requiredEvaluations", () => {
  it("returns the module when it loads", async () => {
    const module = {} as EvaluationsModule
    expect(await requiredEvaluations(async () => module)()).toBe(module)
  })

  it.each([
    ["a Bun resolve failure for the package", { code: "ERR_MODULE_NOT_FOUND", specifier: EVALUATIONS_SPECIFIER }],
    [
      "a Node resolve failure naming the package",
      withCode(
        "Cannot find package '@vindcom/admin-console-enterprise' imported from /app/x.js",
        "ERR_MODULE_NOT_FOUND",
      ),
    ],
    ["the optional-enterprise build stub", new Error(UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE)],
  ])("refuses with license_required when the package is absent (%s)", async (_label, cause) => {
    const error = await refusal(requiredEvaluations(failingWith(cause)))
    expect(error).toBeInstanceOf(EnterpriseEditionRequired)
    expect((error as ApiError).code).toBe("license_required")
    expect(isEvaluationsAbsent(error)).toBe(true)
  })

  it.each([
    ["a syntax error in the installed module", new SyntaxError("Unexpected token")],
    ["a runtime error while the module initialises", new Error("boom")],
    [
      "a missing transitive dependency of the installed module",
      withCode("Cannot find package 'left-pad' imported from /app/ee/x.js", "ERR_MODULE_NOT_FOUND", {
        specifier: "left-pad",
      }),
    ],
  ])("answers 503 for %s", async (_label, cause) => {
    const error = await refusal(requiredEvaluations(failingWith(cause)))
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(503)
    expect((error as ApiError).message).toBe(EVALUATIONS_UNAVAILABLE_MESSAGE)
  })

  it("treats errors other than the edition refusal as not absent", () => {
    expect(isEvaluationsAbsent(new Error("boom"))).toBe(false)
    expect(isEvaluationsAbsent(new EnterpriseEditionRequired())).toBe(true)
  })
})
