import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"
import { ENGINE_ERROR_STATUSES } from "../src/generated/contract.gen.js"
import { UPDATE_ELLMGATE_TEXT, UPDATE_EXTENSION_TEXT } from "../src/engine-refusal.js"

const SDK_DIR = path.resolve(import.meta.dir, "../..")
const ENGINE_SOURCE = path.resolve(SDK_DIR, "../ellmgate-engine/crates/ellmgate-engine/src")
const engineSource = (file: string) => readFileSync(path.join(ENGINE_SOURCE, file), "utf8")

const HTTP_STATUS: Readonly<Record<string, number>> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  GONE: 410,
  PRECONDITION_FAILED: 412,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNPROCESSABLE_ENTITY: 422,
  LOCKED: 423,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,
  GATEWAY_TIMEOUT: 504,
}

const Spec = z.looseObject({
  "x-ellmgate-events": z.array(z.looseObject({ name: z.string() })),
  "x-ellmgate-internal-events": z.array(z.string()),
})
const spec = Spec.parse(JSON.parse(readFileSync(path.join(SDK_DIR, "openapi.v1.json"), "utf8")))

type EngineCode = { readonly code: string; readonly status: string; readonly message: string }

function engineErrorCodes(): EngineCode[] {
  const source = engineSource("api_errors/codes.rs")
  return [...source.matchAll(/^\s+[A-Z]\w* => "([a-z_]+)", ([A-Z_]+), "([^"]*)";$/gm)].map((match) => ({
    code: match[1] ?? "",
    status: match[2] ?? "",
    message: match[3] ?? "",
  }))
}

function engineEvents(visibility: "Public" | "Internal"): string[] {
  const source = engineSource("event_kind.rs")
  return [...source.matchAll(/^\s+\w+ => "([a-z_.]+)", (Public|Internal), \w+;$/gm)]
    .filter((match) => match[2] === visibility)
    .map((match) => match[1] ?? "")
    .sort()
}

describe("v1 contract versus the Rust engine source", () => {
  const codes = engineErrorCodes()

  it("declares exactly the engine's error codes", () => {
    expect(codes.length).toBeGreaterThan(50)
    expect(Object.keys(ENGINE_ERROR_STATUSES).sort()).toEqual(codes.map((entry) => entry.code).sort())
  })

  it("registers the status each engine error code is sent with", () => {
    const registry: Readonly<Record<string, readonly number[]>> = ENGINE_ERROR_STATUSES
    const mismatched = codes.filter((entry) => {
      const status = HTTP_STATUS[entry.status]
      return status === undefined || !(registry[entry.code] ?? []).includes(status)
    })
    expect(mismatched).toEqual([])
  })

  it("renders the engine's own handshake text", () => {
    const text = (code: string) => codes.find((entry) => entry.code === code)?.message
    expect(text("client_api_unsupported")).toBe(UPDATE_EXTENSION_TEXT)
    expect(text("engine_update_required")).toBe(UPDATE_ELLMGATE_TEXT)
  })

  it("lists exactly the engine's public and internal event names", () => {
    expect(spec["x-ellmgate-events"].map((event) => event.name).sort()).toEqual(engineEvents("Public"))
    expect([...spec["x-ellmgate-internal-events"]].sort()).toEqual(engineEvents("Internal"))
  })
})
