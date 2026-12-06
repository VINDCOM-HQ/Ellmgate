import { describe, expect, test } from "bun:test"
import { runFatalTask, StartupAbortedError } from "#lib/server/startup-task-runner.ts"
import { assertHiveMindConsoleEnv, type HiveMindConsoleEnvImporter } from "./hivemind-console-env.ts"

const SECRET_TOKEN = "short-secret-value"

class FakeEnvInvalid extends Error {
  constructor(fields: readonly string[]) {
    super(`HiveMind console environment is invalid: ${fields.join(", ")}`)
    this.name = "HiveMindConsoleEnvInvalid"
  }
}

const absentModule: HiveMindConsoleEnvImporter = async () => {
  throw new Error("This module is part of the Enterprise edition and is not installed.")
}

const installedModule: HiveMindConsoleEnvImporter = async () => ({
  validateHiveMindConsoleEnv: (env) => {
    const token = env.CONSOLE_TO_HIVEMIND_TOKEN
    if (token !== undefined && token.length < 32) {
      throw new FakeEnvInvalid(["CONSOLE_TO_HIVEMIND_TOKEN must be at least 32 characters"])
    }
  },
})

describe("assertHiveMindConsoleEnv", () => {
  test("boots a Community console where the HiveMind module is absent, whatever the environment holds", async () => {
    await expect(
      assertHiveMindConsoleEnv({ CONSOLE_TO_HIVEMIND_TOKEN: SECRET_TOKEN }, absentModule),
    ).resolves.toBeUndefined()
  })

  test("accepts a valid environment when the module is installed", async () => {
    await expect(assertHiveMindConsoleEnv({}, installedModule)).resolves.toBeUndefined()
  })

  test("throws the module's validation error when the module is installed and its environment is invalid", async () => {
    const outcome = await assertHiveMindConsoleEnv({ CONSOLE_TO_HIVEMIND_TOKEN: SECRET_TOKEN }, installedModule).then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBeInstanceOf(FakeEnvInvalid)
    expect(String(outcome)).not.toContain(SECRET_TOKEN)
  })

  test("stops console startup through the fatal task runner without logging the value", async () => {
    const logged: Array<{ message: string; context: Record<string, unknown> }> = []
    const outcome = await runFatalTask(
      "Enterprise configuration check",
      () => assertHiveMindConsoleEnv({ CONSOLE_TO_HIVEMIND_TOKEN: SECRET_TOKEN }, installedModule),
      (message, context) => logged.push({ message, context }),
    ).then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBeInstanceOf(StartupAbortedError)
    expect(logged).toHaveLength(1)
    expect(logged[0]?.message).toBe("Enterprise configuration check failed; startup stopped")
    expect(String(logged[0]?.context.error)).toContain("CONSOLE_TO_HIVEMIND_TOKEN must be at least 32 characters")
    expect(JSON.stringify(logged)).not.toContain(SECRET_TOKEN)
    expect(String(logged[0]?.context.error)).not.toContain(SECRET_TOKEN)
  })

  test("boots when the package itself cannot be resolved", async () => {
    const unresolved: HiveMindConsoleEnvImporter = async () => {
      throw Object.assign(new Error("Cannot find package '@vindcom/hivemind' imported from /app/server.js"), {
        code: "ERR_MODULE_NOT_FOUND",
      })
    }
    await expect(assertHiveMindConsoleEnv({}, unresolved)).resolves.toBeUndefined()
  })

  test.each([
    ["a module evaluation failure", new Error("db pool exploded")],
    ["a syntax error in the installed module", new SyntaxError("Unexpected token")],
    [
      "a missing dependency of the installed module",
      Object.assign(new Error("Cannot find package 'left-pad' imported from /app/ee/hivemind/x.js"), {
        code: "ERR_MODULE_NOT_FOUND",
      }),
    ],
  ])("rethrows %s instead of booting as Community", async (_label, failure) => {
    const broken: HiveMindConsoleEnvImporter = async () => {
      throw failure
    }
    const outcome = await assertHiveMindConsoleEnv({}, broken).then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBe(failure)
  })
})
