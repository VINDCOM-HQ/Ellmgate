import { describe, expect, test } from "bun:test"
import { runFatalTask, StartupAbortedError } from "#lib/server/startup-task-runner.ts"
import { assertConsoleExtensionsEnv, type ConsoleExtensionsEnvImporter } from "./console-extensions-env.ts"

const SECRET_TOKEN = "short-secret-value"

class FakeEnvInvalid extends Error {
  constructor(fields: readonly string[]) {
    super(`Extension environment is invalid: ${fields.join(", ")}`)
    this.name = "ExtensionEnvInvalid"
  }
}

const absentModule: ConsoleExtensionsEnvImporter = async () => {
  throw new Error("This module is part of the Enterprise edition and is not installed.")
}

const installedModule: ConsoleExtensionsEnvImporter = async () => ({
  validateConsoleExtensionsEnv: async (env) => {
    const token = env.EXTENSION_SERVICE_TOKEN
    if (token !== undefined && token.length < 32) {
      throw new FakeEnvInvalid(["EXTENSION_SERVICE_TOKEN must be at least 32 characters"])
    }
  },
})

describe("assertConsoleExtensionsEnv", () => {
  test("boots a Community console where the Enterprise extension module is absent, whatever the environment holds", async () => {
    await expect(
      assertConsoleExtensionsEnv({ EXTENSION_SERVICE_TOKEN: SECRET_TOKEN }, absentModule),
    ).resolves.toBeUndefined()
  })

  test("accepts a valid environment when the module is installed", async () => {
    await expect(assertConsoleExtensionsEnv({}, installedModule)).resolves.toBeUndefined()
  })

  test("throws the module's validation error when the module is installed and its environment is invalid", async () => {
    const outcome = await assertConsoleExtensionsEnv({ EXTENSION_SERVICE_TOKEN: SECRET_TOKEN }, installedModule).then(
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
      () => assertConsoleExtensionsEnv({ EXTENSION_SERVICE_TOKEN: SECRET_TOKEN }, installedModule),
      (message, context) => logged.push({ message, context }),
    ).then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBeInstanceOf(StartupAbortedError)
    expect(logged).toHaveLength(1)
    expect(logged[0]?.message).toBe("Enterprise configuration check failed; startup stopped")
    expect(String(logged[0]?.context.error)).toContain("EXTENSION_SERVICE_TOKEN must be at least 32 characters")
    expect(JSON.stringify(logged)).not.toContain(SECRET_TOKEN)
    expect(String(logged[0]?.context.error)).not.toContain(SECRET_TOKEN)
  })

  test("boots when the package itself cannot be resolved", async () => {
    const unresolved: ConsoleExtensionsEnvImporter = async () => {
      throw Object.assign(
        new Error("Cannot find package '@vindcom/admin-console-enterprise' imported from /app/server.js"),
        {
          code: "ERR_MODULE_NOT_FOUND",
        },
      )
    }
    await expect(assertConsoleExtensionsEnv({}, unresolved)).resolves.toBeUndefined()
  })

  test.each([
    ["a module evaluation failure", new Error("db pool exploded")],
    ["a syntax error in the installed module", new SyntaxError("Unexpected token")],
    [
      "a missing dependency of the installed module",
      Object.assign(new Error("Cannot find package 'left-pad' imported from /app/ee/admin-console-enterprise/x.js"), {
        code: "ERR_MODULE_NOT_FOUND",
      }),
    ],
  ])("rethrows %s instead of booting as Community", async (_label, failure) => {
    const broken: ConsoleExtensionsEnvImporter = async () => {
      throw failure
    }
    const outcome = await assertConsoleExtensionsEnv({}, broken).then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBe(failure)
  })
})
