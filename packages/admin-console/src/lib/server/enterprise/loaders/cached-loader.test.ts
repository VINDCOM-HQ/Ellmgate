import { beforeEach, describe, expect, mock, test } from "bun:test"

const warnings: Array<{ event: string; fields: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: () => {},
    warn: (event: string, fields: unknown) => warnings.push({ event, fields }),
    info: () => {},
    debug: () => {},
  },
}))

const { createCachedEnterpriseLoader } = await import("./cached-loader.ts")
const { EnterpriseEditionRequired } = await import("../errors.ts")

const LEAKY_FAILURE = "Cannot find module '/srv/ellmgate/premium/src/console/index.ts' from node_modules/@vindcom"

beforeEach(() => {
  warnings.length = 0
})

describe("createCachedEnterpriseLoader failure reporting", () => {
  test("warns with only the module name and error name, and keeps the original error as the cause", async () => {
    const original = new TypeError(LEAKY_FAILURE)
    const loader = createCachedEnterpriseLoader("shadow-ai", async () => {
      throw original
    })
    const outcome = await loader.load().then(
      () => null,
      (error: unknown) => error,
    )
    expect(outcome).toBeInstanceOf(EnterpriseEditionRequired)
    expect(outcome instanceof Error ? outcome.cause : null).toBe(original)
    expect(outcome instanceof Error ? outcome.message : "").not.toMatch(/[\/]|Cannot find module/)
    expect(warnings).toEqual([
      { event: "enterprise module load failed", fields: { module: "shadow-ai", errorName: "TypeError" } },
    ])
    expect(JSON.stringify(warnings)).not.toMatch(/[\/]|Cannot find module|node_modules/)
  })

  test("warns once however often a missing module is asked for, and still refuses every time", async () => {
    let attempts = 0
    const loader = createCachedEnterpriseLoader("scanners", async () => {
      attempts += 1
      throw new TypeError("module not installed")
    })
    const outcomes = await Promise.all(
      [1, 2, 3].map(() =>
        loader.load().then(
          () => null,
          (error: unknown) => error,
        ),
      ),
    )
    const later = await loader.load().then(
      () => null,
      (error: unknown) => error,
    )
    expect([...outcomes, later].every((outcome) => outcome instanceof EnterpriseEditionRequired)).toBe(true)
    expect(attempts).toBeGreaterThanOrEqual(2)
    expect(warnings).toEqual([
      { event: "enterprise module load failed", fields: { module: "scanners", errorName: "TypeError" } },
    ])
  })

  test("does not warn once the module has loaded", async () => {
    const loader = createCachedEnterpriseLoader("evaluations", async () => ({ ready: true }))
    expect(await loader.load()).toEqual({ ready: true })
    expect(warnings).toEqual([])
  })
})
