import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"

const ROUTES_ROOT = join(import.meta.dir, "..", "..", "..")
const DEVICE_ROOT = import.meta.dir
const METHOD_EXPORT = /export const (GET|HEAD|POST|PUT|PATCH|DELETE)\b/g
const VERB_SEGMENT =
  /^(enroll|unenroll|deregister|relinquish|delegate|rotate-key|identity-change|lease-renew|verify|approve|revoke|suspend|resume|activate|fetch|test|simulate|dismiss|archive|evaluate|rotate)$/

const GATED: ReadonlyArray<string> = [
  "POST /api/v1/device/audit-events",
  "POST /api/v1/device/audit-reports",
  "POST /api/v1/device/bootstrap",
  "HEAD /api/v1/device/config",
  "GET /api/v1/device/config",
  "GET /api/v1/device/events",
  "POST /api/v1/device/heartbeats",
  "POST /api/v1/device/observability/logs",
  "POST /api/v1/device/shadow-ai",
  "GET /api/v1/device/web-category-packs/{sha256}",
]

const PROOF_PROTOCOL: ReadonlyArray<string> = [
  "POST /api/v1/device/enrollments",
  "POST /api/v1/device/unenrollments",
  "POST /api/v1/device/machine-attestations",
  "POST /api/v1/device/user-keys",
  "POST /api/v1/device/user-key-relinquishments",
  "POST /api/v1/device/agent-heartbeats",
  "GET /api/v1/device/agent-policies",
  "POST /api/v1/device/agent-inventories",
]

const BOT_HOST: ReadonlyArray<string> = [
  "POST /api/v1/device/bot-host/audit-events",
  "POST /api/v1/device/bot-host/delegations",
  "POST /api/v1/device/bot-host/identity-changes",
  "POST /api/v1/device/bot-host/key-rotations",
  "POST /api/v1/device/bot-host/lease",
  "DELETE /api/v1/device/bot-host/lease",
  "POST /api/v1/device/bot-host/lease/renewals",
  "GET /api/v1/device/bot-host/revocations",
  "GET /api/v1/device/bot-host/turn-config",
]

const OTHER: ReadonlyArray<string> = [
  "GET /api/v1/device/config-signing-key",
  "DELETE /api/v1/device/registrations/{hostname}",
  "GET /api/v1/device/sign-in-settings",
]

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

function endpoints(): Array<{ endpoint: string; source: string }> {
  return handlerFiles(DEVICE_ROOT).flatMap((file) => {
    const source = readFileSync(file, "utf8")
    return Array.from(source.matchAll(METHOD_EXPORT), (match) => ({
      endpoint: `${match[1]} ${routePathOf(file)}`,
      source,
    }))
  })
}

describe("console device routes", () => {
  it("serves the device API only under /api/v1/device", () => {
    expect(existsSync(join(ROUTES_ROOT, "api", "v1", "agent"))).toBe(false)
  })

  it("serves exactly the catalogued device endpoints", () => {
    const served = endpoints()
      .map((entry) => entry.endpoint)
      .sort()
    expect(served).toEqual([...GATED, ...PROOF_PROTOCOL, ...BOT_HOST, ...OTHER].sort())
  })

  it("passes every device-caller endpoint through the one device gate", () => {
    const ungated = endpoints()
      .filter((entry) => GATED.includes(entry.endpoint))
      .filter((entry) => !entry.source.includes("requireDeviceCaller("))
      .map((entry) => entry.endpoint)
    expect(ungated).toEqual([])
  })

  it("authenticates every session-capable device endpoint with the device-only guard", () => {
    const sessionCapable = endpoints().filter((entry) => !BOT_HOST.includes(entry.endpoint))
    const directAuth = sessionCapable
      .filter((entry) => /\brequireAuth\(/.test(entry.source) && !entry.source.includes("requireDeviceAuth("))
      .map((entry) => entry.endpoint)
    expect(directAuth).toEqual([])
    const guarded = sessionCapable
      .filter((entry) => entry.source.includes("requireDeviceCaller(") || entry.source.includes("requireDeviceAuth("))
      .map((entry) => entry.endpoint)
      .sort()
    expect(guarded).toEqual(
      [
        ...GATED,
        "GET /api/v1/device/config-signing-key",
        "DELETE /api/v1/device/registrations/{hostname}",
        "POST /api/v1/device/user-keys",
      ].sort(),
    )
  })

  it("names device paths with nouns, never verbs", () => {
    const verbs = endpoints()
      .flatMap((entry) => entry.endpoint.split(" ")[1]!.split("/"))
      .filter((segment) => VERB_SEGMENT.test(segment))
    expect(verbs).toEqual([])
  })
})
