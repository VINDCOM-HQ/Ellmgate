import { describe, expect, it } from "bun:test"
import {
  isEnterpriseModuleAbsent,
  packageNameOf,
  UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE,
} from "./enterprise-module-absence"
import { UNAVAILABLE_ENTERPRISE_MODULE_CODE } from "./vite-optional-enterprise"

const SPECIFIER = "@vindcom/example-enterprise/console"

function withCode(message: string, code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra })
}

describe("isEnterpriseModuleAbsent", () => {
  it("recognises the optional-enterprise build stub", () => {
    expect(isEnterpriseModuleAbsent(new Error(UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE), SPECIFIER)).toBe(true)
  })

  it("matches the message the build stub throws", () => {
    let thrown: unknown
    try {
      new Function(UNAVAILABLE_ENTERPRISE_MODULE_CODE)()
    } catch (error) {
      thrown = error
    }
    expect(isEnterpriseModuleAbsent(thrown, SPECIFIER)).toBe(true)
  })

  it("recognises a Bun resolve failure for the package", () => {
    const error = { name: "ResolveMessage", code: "ERR_MODULE_NOT_FOUND", specifier: SPECIFIER, message: "x" }
    expect(isEnterpriseModuleAbsent(error, SPECIFIER)).toBe(true)
  })

  it("recognises a Node resolve failure naming the package", () => {
    const error = withCode(
      "Cannot find package '@vindcom/example-enterprise' imported from /app/x.js",
      "ERR_MODULE_NOT_FOUND",
    )
    expect(isEnterpriseModuleAbsent(error, SPECIFIER)).toBe(true)
  })

  it("does not treat a missing transitive dependency of an installed module as absence", () => {
    const error = withCode(
      "Cannot find package 'left-pad' imported from /app/vendor/example/x.js",
      "ERR_MODULE_NOT_FOUND",
      {
        specifier: "left-pad",
      },
    )
    expect(isEnterpriseModuleAbsent(error, SPECIFIER)).toBe(false)
  })

  it.each([
    [new Error("boom")],
    [new SyntaxError("Unexpected token")],
    [withCode("Cannot find package '@vindcom/example-enterprise'", "ERR_PACKAGE_PATH_NOT_EXPORTED")],
    [null],
    ["not installed"],
  ])("rethrows-worthy failure %p is not absence", (error) => {
    expect(isEnterpriseModuleAbsent(error, SPECIFIER)).toBe(false)
  })
})

describe("packageNameOf", () => {
  it("keeps the scope of a scoped specifier", () => {
    expect(packageNameOf("@vindcom/example-enterprise/console")).toBe("@vindcom/example-enterprise")
    expect(packageNameOf("lodash/fp")).toBe("lodash")
  })
})
