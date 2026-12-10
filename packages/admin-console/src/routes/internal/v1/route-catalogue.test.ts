import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"

const ROUTES_ROOT = join(import.meta.dir, "..", "..")
const INTERNAL_ROOT = import.meta.dir
const METHOD_EXPORT = /export const (GET|POST|PUT|PATCH|DELETE)\b/g

function handlerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return handlerFiles(path)
    return name === "+server.ts" ? [path] : []
  })
}

function routePathOf(file: string): string {
  const segments = relative(ROUTES_ROOT, file).split(sep).slice(0, -1)
  return `/${segments.map((segment) => segment.replace(/^\[(.+)\]$/, "{$1}")).join("/")}`
}

function isExtensionMount(file: string): boolean {
  return relative(INTERNAL_ROOT, file)
    .split(sep)
    .some((segment) => segment.startsWith("[..."))
}

function consoleEndpoints(): string[] {
  return handlerFiles(INTERNAL_ROOT)
    .filter((file) => !isExtensionMount(file))
    .flatMap((file) => {
      const source = readFileSync(file, "utf8")
      return Array.from(source.matchAll(METHOD_EXPORT), (match) => `${match[1]} ${routePathOf(file)}`)
    })
}

function normalised(endpoint: string): string {
  return endpoint.replace(/\{[^}]+\}/g, "{}")
}

describe("console internal routes", () => {
  const served = consoleEndpoints().map(normalised).sort()
  const catalogued = ConsoleGatewayContract.routes
    .filter((route) => route.callee === "console")
    .map((route) => normalised(`${route.method} ${route.path}`))
    .sort()

  it("serves exactly the routes the shared catalogue names, so no caller path lacks a handler", () => {
    expect(served).toEqual(catalogued)
  })

  it("keeps every service-to-service route out of the public /api tree", () => {
    expect(existsSync(join(ROUTES_ROOT, "api", "v1", "internal"))).toBe(false)
  })

  it("answers every JSON route through the contract reply helpers, never a raw Response.json", () => {
    const raw = handlerFiles(INTERNAL_ROOT)
      .filter((file) => readFileSync(file, "utf8").includes("Response.json("))
      .map((file) => routePathOf(file))
    expect(raw).toEqual([])
  })

  it("builds a raw Response only for the signed documents the contract serves verbatim", () => {
    const raw = handlerFiles(INTERNAL_ROOT)
      .filter((file) => readFileSync(file, "utf8").includes("new Response("))
      .map((file) => routePathOf(file))
      .sort()
    expect(raw).toEqual(["/internal/v1/gateway/enrollment-revocations", "/internal/v1/gateway/trusted-issuers"])
  })
})
