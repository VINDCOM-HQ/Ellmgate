import { describe, it, expect, mock } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isEnterpriseSpecifier, readEnterpriseNpmSpecifiers } from "@ellmgate-ai/util/vite-optional-enterprise"
import { ApiError } from "./api-utils"

const LEAKY_FAILURE = "Cannot find module '/srv/ellmgate/premium/src/console/index.ts' from node_modules/@vindcom"

const LOADER_DIR = join(import.meta.dir, "enterprise", "loaders")
const ENTERPRISE_PACKAGES = readEnterpriseNpmSpecifiers(
  join(import.meta.dir, "..", "..", "..", "..", "..", "editions.json"),
)
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g

const ENTERPRISE_SPECIFIERS = [
  ...new Set(
    readdirSync(LOADER_DIR)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) => [...readFileSync(join(LOADER_DIR, file), "utf8").matchAll(DYNAMIC_IMPORT)])
      .map((match) => match[1] ?? "")
      .filter((specifier) => isEnterpriseSpecifier(specifier, ENTERPRISE_PACKAGES)),
  ),
]

for (const specifier of ENTERPRISE_SPECIFIERS) {
  mock.module(specifier, () => {
    throw new Error(LEAKY_FAILURE)
  })
}

const loader = await import("./enterprise-loader")

const LOADERS: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
  ["loadEnterpriseOidcLogin", loader.loadEnterpriseOidcLogin],
  ["loadEnterpriseScanners", loader.loadEnterpriseScanners],
  ["loadSiemExportEngine", loader.loadSiemExportEngine],
  ["loadGatewayRequestLog", loader.loadGatewayRequestLog],
  ["loadConsoleExtensions", loader.loadConsoleExtensions],
  ["loadEvaluations", loader.loadEvaluations],
]

function expectLeakFreeEditionError(error: unknown): void {
  expect(error).toBeInstanceOf(loader.EnterpriseEditionRequired)
  expect(loader.isEnterpriseEditionRequired(error)).toBe(true)
  const apiError = error as ApiError
  expect(apiError.status).toBe(403)
  expect(apiError.code).toBe("license_required")
  expect(apiError.message).not.toMatch(/[\\/]|node_modules|ee[\\/]|src[\\/]|Cannot find module/)
}

describe("EnterpriseEditionRequired", () => {
  it("is a 403 ApiError with a generic, leak-free message and a code", () => {
    const e = new loader.EnterpriseEditionRequired()
    expect(e).toBeInstanceOf(Error)
    expect(Object.getPrototypeOf(e.constructor)?.name).toBe(ApiError.name)
    expect(e.status).toBe(403)
    expect(e.code).toBe(loader.LICENSE_REQUIRED_CODE)
    expect(e.details).toEqual({ requirement: "edition" })
    expect(e.message).toMatch(/enterprise/i)
    expect(e.message).not.toMatch(/stack|trace|\/src\/|undefined|node_modules/i)
  })
})

describe("Enterprise loaders without the Enterprise packages", () => {
  for (const [name, load] of LOADERS) {
    it(`${name} rejects with a leak-free 403`, async () => {
      const outcome = await load().then(
        () => null,
        (error: unknown) => error,
      )
      expectLeakFreeEditionError(outcome)
    })
  }

  it("keeps synchronous scanner access fail-closed when the suite never loaded", () => {
    expect(loader.enterpriseScannersLoaded()).toBe(false)
    expect(() => loader.getLoadedEnterpriseScanners()).toThrow(loader.EnterpriseEditionRequired)
  })
})

describe("createCachedEnterpriseLoader", () => {
  it("retries after a failed import and caches the first success", async () => {
    let attempts = 0
    const cached = loader.createCachedEnterpriseLoader("test-module", async () => {
      attempts += 1
      if (attempts === 1) throw new Error(LEAKY_FAILURE)
      return { attempt: attempts }
    })
    const first = await cached.load().then(
      () => null,
      (error: unknown) => error,
    )
    expectLeakFreeEditionError(first)
    expect(cached.peek()).toBeNull()
    expect(await cached.load()).toEqual({ attempt: 2 })
    expect(await cached.load()).toEqual({ attempt: 2 })
    expect(attempts).toBe(2)
  })
})
