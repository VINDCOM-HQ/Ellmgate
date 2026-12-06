import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { createValidator, unsupportedKeywords } from "./json-schema-v1.js"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const SDK_DIR = path.resolve(scriptDir, "../..")
const REPO_ROOT = path.resolve(SDK_DIR, "../..")
const SPEC_PATH = path.join(SDK_DIR, "openapi.v1.json")
const CONTRACT_DIR = path.join(SDK_DIR, "contract/v1")
const VERSION_FILE = path.join(REPO_ROOT, "release/version.json")
const METHODS = ["get", "post", "put", "patch", "delete"] as const

const Parameter = z.looseObject({ $ref: z.string().optional(), name: z.string().optional(), in: z.string().optional() })
const MediaType = z.looseObject({ schema: z.unknown() })
const Response = z.looseObject({ $ref: z.string().optional(), content: z.record(z.string(), MediaType).optional() })
const Operation = z.looseObject({
  operationId: z.string(),
  tags: z.array(z.string()),
  parameters: z.array(Parameter),
  requestBody: z.looseObject({ required: z.boolean(), content: z.record(z.string(), MediaType) }).optional(),
  responses: z.record(z.string(), Response),
  "x-ellmgate-error-codes": z.array(z.string()),
})
const EventEntry = z.object({
  name: z.string(),
  data: z.string(),
  scope: z.enum(["stream", "broadcast", "engine", "workspace"]),
  terminal: z.boolean().optional(),
})
const Spec = z.looseObject({
  openapi: z.literal("3.1.1"),
  info: z.looseObject({
    title: z.string(),
    version: z.literal("1"),
    "x-ellmgate-api-revision": z.number().int().min(1),
  }),
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
  components: z.looseObject({
    schemas: z.record(z.string(), z.unknown()),
    parameters: z.record(z.string(), z.unknown()),
    responses: z.record(z.string(), z.unknown()),
  }),
  "x-ellmgate-error-codes": z.record(z.string(), z.object({ statuses: z.array(z.number().int()) })),
  "x-ellmgate-events": z.array(EventEntry),
  "x-ellmgate-internal-events": z.array(z.string()),
})
const CatalogRoute = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string(),
  axumPath: z.string(),
  operationId: z.string(),
  tag: z.string(),
  idParams: z.array(z.object({ name: z.string(), kind: z.string() })),
  expiry: z.enum(["locked", "open"]),
  action: z.enum(["user_action", "background", "read"]),
  storage: z.enum(["guarded", "unguarded"]),
  needsSignedInSession: z.boolean(),
  bodyLimitBytes: z.number().int().positive().nullable(),
  revokeApprovalsAfter: z.boolean(),
  contract: z.enum(["public", "engine_only"]),
  workspaceScoped: z.boolean(),
  botWorker: z.boolean(),
  idempotencyKey: z.boolean(),
})
const Catalog = z.object({
  version: z.literal(1),
  apiRevision: z.number().int().min(1),
  note: z.string(),
  routes: z.array(CatalogRoute),
})
const Exchange = z.object({
  operationId: z.string(),
  request: z.object({
    pathParams: z.record(z.string(), z.string()).optional(),
    query: z.record(z.string(), z.string()).optional(),
    headers: z.record(z.string(), z.string()),
    body: z.unknown().optional(),
  }),
  response: z.object({
    status: z.number().int(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
  }),
})
const ErrorEnvelope = z.object({ error: z.object({ code: z.string(), status: z.number().int() }) })
const SchemaWithOneOf = z.looseObject({ oneOf: z.array(z.object({ $ref: z.string() })) })
const FrameSchema = z.looseObject({ properties: z.object({ event: z.object({ const: z.string() }) }).loose() })
const EnumSchema = z.looseObject({ enum: z.array(z.string()) })
const VersionFile = z.looseObject({ api: z.looseObject({ revision: z.number().int() }) })

type OperationEntry = { method: (typeof METHODS)[number]; path: string; op: z.infer<typeof Operation> }

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"))
}

const rawSpecText = readFileSync(SPEC_PATH, "utf8")
const spec = Spec.parse(JSON.parse(rawSpecText))
const catalog = Catalog.parse(readJson(path.join(CONTRACT_DIR, "route-catalog.json")))
const schemas = spec.components.schemas
const validator = createValidator(schemas)

const operations: OperationEntry[] = Object.entries(spec.paths).flatMap(([routePath, methods]) =>
  METHODS.filter((method) => method in methods).map((method) => ({
    method,
    path: routePath,
    op: Operation.parse(methods[method]),
  })),
)
const operationsById = new Map(operations.map((entry) => [entry.op.operationId, entry]))

function jsonFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
}

function refName(value: unknown): string {
  return z.object({ $ref: z.string() }).parse(value).$ref.split("/").at(-1) ?? ""
}

function collectRefs(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(collectRefs)
  if (typeof node !== "object" || node === null) return []
  return Object.entries(node).flatMap(([key, value]) =>
    key === "$ref" && typeof value === "string" ? [value] : collectRefs(value),
  )
}

function resolvePointer(pointer: string): unknown {
  return pointer
    .replace(/^#\//, "")
    .split("/")
    .reduce<unknown>(
      (node, segment) =>
        typeof node === "object" && node !== null ? (node as Record<string, unknown>)[segment] : undefined,
      spec,
    )
}

function headerNames(op: z.infer<typeof Operation>): string[] {
  return op.parameters
    .map((param) => (param.$ref ? Parameter.parse(resolvePointer(param.$ref)) : param))
    .filter((param) => param.in === "header")
    .map((param) => param.name ?? "")
}

function queryNames(op: z.infer<typeof Operation>): string[] {
  return op.parameters.filter((param) => param.in === "query").map((param) => param.name ?? "")
}

function templateParams(routePath: string): string[] {
  return [...routePath.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
}

function jsonSchemaOf(response: z.infer<typeof Response> | undefined, mediaType: string): unknown {
  return response?.content?.[mediaType]?.schema
}

function responseFor(op: z.infer<typeof Operation>, status: number) {
  const exact = op.responses[String(status)]
  if (exact) return { kind: "declared" as const, response: exact }
  const range = op.responses[`${String(status)[0]}XX`]
  return range ? { kind: "range" as const, response: range } : { kind: "missing" as const, response: undefined }
}

describe("contract validator negative controls", () => {
  const block = {
    id: "bk_01jcz8k3m5n6p7q8r9s0t00001",
    sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
    messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001",
    order: 0,
    type: "text",
    text: "hi",
  }
  const check = (schema: string, value: unknown) =>
    validator.validate({ $ref: `#/components/schemas/${schema}` }, value)

  it("accepts a valid block", () => {
    expect(check("MessageBlock", block)).toEqual([])
  })

  it("rejects a missing field, an extra field, a wrong type and an unknown discriminator", () => {
    const { order: _order, ...withoutOrder } = block
    expect(check("MessageBlock", withoutOrder).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, partID: "prt_1" }).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, order: "0" }).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, type: "step-start" }).length).toBeGreaterThan(0)
    expect(check("ApprovalDecision", { decision: "once" }).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, id: "prt_1" }).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, sessionId: "ses_01jcz8k3m5n6p7q8r9s0t00001" }).length).toBeGreaterThan(0)
    expect(check("MessageBlock", { ...block, messageId: "mg_01JCZ8K3M5N6P7Q8R9S0T00001" }).length).toBeGreaterThan(0)
    expect(check("ErrorResponse", { name: "NotFoundError", data: { message: "x" } }).length).toBeGreaterThan(0)
  })
})

describe("openapi.v1.json structure", () => {
  it("has no schema URL or urn identifiers", () => {
    expect(rawSpecText.includes("$schema")).toBe(false)
    expect(/\burn:/i.test(rawSpecText)).toBe(false)
  })

  it("resolves every $ref", () => {
    const unresolved = [...new Set(collectRefs(spec))].filter((pointer) => resolvePointer(pointer) === undefined)
    expect(unresolved).toEqual([])
  })

  it("uses only schema keywords the contract validator understands", () => {
    expect(Object.entries(schemas).flatMap(([name, schema]) => unsupportedKeywords(schema, name))).toEqual([])
  })

  it("matches release/version.json api.revision when that file exists", () => {
    const revision = existsSync(VERSION_FILE) ? VersionFile.parse(readJson(VERSION_FILE)).api.revision : 1
    expect(spec.info["x-ellmgate-api-revision"]).toBe(revision)
    expect(catalog.apiRevision).toBe(revision)
  })

  it("names every operation lowerCamelCase, uniquely, under /api/v1 with one tag", () => {
    const ids = operations.map((entry) => entry.op.operationId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const { path: routePath, op } of operations) {
      expect(op.operationId).toMatch(/^[a-z][a-zA-Z0-9]*$/)
      expect(routePath.startsWith("/api/v1/")).toBe(true)
      expect(op.tags).toHaveLength(1)
    }
  })

  it("gives every operation the client header, its path parameters, error codes and the error envelope", () => {
    const registry = spec["x-ellmgate-error-codes"]
    for (const { path: routePath, op } of operations) {
      expect(headerNames(op)).toContain("x-ellmgate-client")
      const declared = op.parameters
        .map((param) => (param.$ref ? Parameter.parse(resolvePointer(param.$ref)) : param))
        .filter((param) => param.in === "path")
        .map((param) => param.name)
      expect(declared.sort()).toEqual(templateParams(routePath).sort())
      expect(op["x-ellmgate-error-codes"].length).toBeGreaterThan(0)
      expect(op["x-ellmgate-error-codes"].filter((code) => !(code in registry))).toEqual([])
      expect(op.responses["4XX"]?.$ref).toBe("#/components/responses/Error")
      expect(op.responses["5XX"]?.$ref).toBe("#/components/responses/Error")
    }
    expect(refName(jsonSchemaOf(Response.parse(spec.components.responses.Error), "application/json"))).toBe(
      "ErrorResponse",
    )
  })

  it("keeps error codes snake_case with 4xx or 5xx statuses", () => {
    for (const [code, { statuses }] of Object.entries(spec["x-ellmgate-error-codes"])) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(statuses.every((status) => status >= 400 && status <= 599)).toBe(true)
    }
  })
})

describe("route-catalog.json", () => {
  it("lists exactly the operations of the spec", () => {
    const fromSpec = operations
      .map((entry) => `${entry.method.toUpperCase()} ${entry.path} ${entry.op.operationId}`)
      .sort()
    const fromCatalog = catalog.routes.map((route) => `${route.method} ${route.path} ${route.operationId}`).sort()
    expect(fromCatalog).toEqual(fromSpec)
  })

  it("agrees with the spec on tags, path parameters and the workspace header", () => {
    for (const route of catalog.routes) {
      const entry = operationsById.get(route.operationId)
      expect(entry).toBeDefined()
      if (!entry) continue
      expect(route.tag).toBe(entry.op.tags[0])
      expect(route.idParams.map((param) => param.name)).toEqual(templateParams(route.path))
      expect(route.axumPath).toBe(route.path.replace(/\{([^}]+)\}/g, ":$1"))
      expect(headerNames(entry.op).includes("x-ellmgate-workspace")).toBe(route.workspaceScoped)
      expect({ operation: route.operationId, idempotent: headerNames(entry.op).includes("Idempotency-Key") }).toEqual({
        operation: route.operationId,
        idempotent: route.idempotencyKey,
      })
      if (route.idempotencyKey) expect(entry.op["x-ellmgate-error-codes"]).toContain("idempotency_key_reused")
      if (route.expiry === "locked") expect(entry.op["x-ellmgate-error-codes"]).toContain("session_expired")
      expect(entry.op["x-ellmgate-error-codes"].includes("storage_locked")).toBe(route.storage === "guarded")
    }
  })

  it("keeps the bot worker to the agreed v1 subset", () => {
    const bot = catalog.routes
      .filter((route) => route.botWorker)
      .map((route) => `${route.method} ${route.path}`)
      .sort()
    expect(bot).toEqual(
      [
        "POST /api/v1/sessions",
        "POST /api/v1/sessions/{sessionId}/turns",
        "POST /api/v1/sessions/{sessionId}/turns/current/cancellation",
        "POST /api/v1/approvals/{approvalId}/decision",
        "POST /api/v1/questions/{questionId}/answer",
        "POST /api/v1/questions/{questionId}/dismissal",
        "GET /api/v1/events",
        "GET /api/v1/sessions/{sessionId}/messages/{messageId}",
        "GET /api/v1/system/health",
      ].sort(),
    )
  })

  it("names commands as noun sub-resources, never verbs", () => {
    const lastSegments = catalog.routes.map((route) => route.path.split("/").at(-1) ?? "")
    expect(
      lastSegments.filter((segment) => ["refresh", "reset", "rewind-preview", "export-preview"].includes(segment)),
    ).toEqual([])
  })

  it("serves no retired surface", () => {
    const paths = catalog.routes.map((route) => route.path)
    expect(paths.some((routePath) => /automation|\/share|\/tui\/|dispose|\/log$/.test(routePath))).toBe(false)
    expect(catalog.routes.some((route) => route.method === "PATCH" && route.path.includes("/settings"))).toBe(false)
  })
})

describe("events", () => {
  const registry = spec["x-ellmgate-events"]
  const frameRefs = SchemaWithOneOf.parse(schemas.EventFrame).oneOf.map((option) => option.$ref.split("/").at(-1) ?? "")
  const frameEvents = frameRefs.map((name) => FrameSchema.parse(schemas[name]).properties.event.const)

  it("declares one frame per registered public event", () => {
    expect([...frameEvents].sort()).toEqual(registry.map((event) => event.name).sort())
    expect([...EnumSchema.parse(schemas.EngineEventName).enum].sort()).toEqual(
      registry.map((event) => event.name).sort(),
    )
    expect(new Set(frameEvents).size).toBe(frameEvents.length)
  })

  it("names events <noun>[.<noun>].<verb> and keeps internal audit events off the streams", () => {
    for (const event of registry) {
      expect(event.name).toMatch(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/)
      expect(event.data in schemas).toBe(true)
    }
    const internal = new Set(spec["x-ellmgate-internal-events"])
    expect(registry.filter((event) => internal.has(event.name))).toEqual([])
    expect(registry.filter((event) => event.terminal).map((event) => event.name)).toEqual(["sign_in.expired"])
  })
})

describe("golden fixtures", () => {
  const fixtureDir = path.join(CONTRACT_DIR, "fixtures")
  const files = jsonFiles(fixtureDir)
  const bySchema = (schema: string) => files.filter((file) => file.startsWith(`${schema}.`))

  it("validates every fixture against its schema", () => {
    for (const file of files) {
      const schemaName = file.split(".")[0]
      expect({ file, known: schemaName in schemas }).toEqual({ file, known: true })
      expect({
        file,
        issues: validator.validate(
          { $ref: `#/components/schemas/${schemaName}` },
          readJson(path.join(fixtureDir, file)),
        ),
      }).toEqual({
        file,
        issues: [],
      })
    }
  })

  it("covers every block type, tool status and event", () => {
    const tags = (schema: string, discriminator: string) =>
      new Set(
        bySchema(schema).map(
          (file) => z.record(z.string(), z.unknown()).parse(readJson(path.join(fixtureDir, file)))[discriminator],
        ),
      )
    const variants = (schema: string, discriminator: string) =>
      SchemaWithOneOf.parse(schemas[schema]).oneOf.map((option) => {
        const variant = z
          .looseObject({ properties: z.record(z.string(), z.looseObject({ const: z.string().optional() })) })
          .parse(validator.resolve(option.$ref))
        return variant.properties[discriminator]?.const
      })
    expect(variants("MessageBlock", "type").filter((tag) => !tags("MessageBlock", "type").has(tag))).toEqual([])
    expect(
      variants("ToolCallProgress", "status").filter((tag) => !tags("ToolCallProgress", "status").has(tag)),
    ).toEqual([])
    expect(registry().filter((name) => !tags("EventFrame", "event").has(name))).toEqual([])
  })

  it("covers the TurnError codes clients branch on", () => {
    const codes = new Set(
      bySchema("TurnError").map(
        (file) =>
          z
            .object({ code: z.string() })
            .loose()
            .parse(readJson(path.join(fixtureDir, file))).code,
      ),
    )
    const expected = [
      "session_expired",
      "provider_auth_failed",
      "sign_in_untrusted",
      "device_proof_invalid",
      "cancelled",
      "output_limit_reached",
      "upstream_error",
      "model_not_available",
      "config_pending",
      "device_key_unavailable",
      "turn_failed",
    ]
    expect(expected.filter((code) => !codes.has(code))).toEqual([])
  })

  function registry(): string[] {
    return spec["x-ellmgate-events"].map((event) => event.name)
  }
})

describe("golden exchanges", () => {
  const exchangeDir = path.join(CONTRACT_DIR, "exchanges")
  const exchanges = jsonFiles(exchangeDir).map((file) => ({
    file,
    exchange: Exchange.parse(readJson(path.join(exchangeDir, file))),
  }))
  const clientPattern = new RegExp(
    z
      .object({ schema: z.object({ pattern: z.string() }) })
      .loose()
      .parse(spec.components.parameters.ClientHeader).schema.pattern,
  )

  it("has at least one success exchange for every operation", () => {
    const covered = new Set(
      exchanges.filter(({ exchange }) => exchange.response.status < 400).map(({ exchange }) => exchange.operationId),
    )
    expect(operations.map((entry) => entry.op.operationId).filter((id) => !covered.has(id))).toEqual([])
  })

  it("matches each request and response to its operation", () => {
    for (const { file, exchange } of exchanges) {
      const entry = operationsById.get(exchange.operationId)
      expect({ file, known: entry !== undefined }).toEqual({ file, known: true })
      if (!entry) continue
      const { op } = entry
      expect({ file, client: clientPattern.test(exchange.request.headers["x-ellmgate-client"] ?? "") }).toEqual({
        file,
        client: true,
      })
      expect({ file, params: Object.keys(exchange.request.pathParams ?? {}).sort() }).toEqual({
        file,
        params: templateParams(entry.path).sort(),
      })
      expect({
        file,
        query: Object.keys(exchange.request.query ?? {}).filter((name) => !queryNames(op).includes(name)),
      }).toEqual({ file, query: [] })
      const bodySchema = op.requestBody?.content["application/json"]?.schema
      if (exchange.request.body !== undefined) {
        expect({ file, hasBody: bodySchema !== undefined }).toEqual({ file, hasBody: true })
        expect({ file, issues: validator.validate(bodySchema, exchange.request.body) }).toEqual({ file, issues: [] })
      } else {
        expect({ file, bodyOptional: op.requestBody === undefined || !op.requestBody.required }).toEqual({
          file,
          bodyOptional: true,
        })
      }
      checkResponse(file, op, exchange.response)
    }
  })

  it("names the created item in Location on every 201", () => {
    for (const { op } of operations) {
      const created = op.responses["201"]
      if (!created) continue
      expect({
        operation: op.operationId,
        location: JSON.stringify(created).includes("#/components/headers/Location"),
      }).toEqual({
        operation: op.operationId,
        location: true,
      })
    }
    for (const { file, exchange } of exchanges.filter(({ exchange }) => exchange.response.status === 201)) {
      expect({ file, location: exchange.response.headers?.location?.startsWith("/api/v1/") ?? false }).toEqual({
        file,
        location: true,
      })
    }
  })

  function checkResponse(file: string, op: z.infer<typeof Operation>, response: z.infer<typeof Exchange>["response"]) {
    const found = responseFor(op, response.status)
    expect({ file, status: response.status, found: found.kind !== "missing" }).toEqual({
      file,
      status: response.status,
      found: true,
    })
    if (response.status >= 400) {
      const envelope = ErrorEnvelope.parse(response.body)
      expect({
        file,
        issues: validator.validate({ $ref: "#/components/schemas/ErrorResponse" }, response.body),
      }).toEqual({ file, issues: [] })
      expect({ file, codeDeclared: op["x-ellmgate-error-codes"].includes(envelope.error.code) }).toEqual({
        file,
        codeDeclared: true,
      })
      expect({ file, statusMatches: envelope.error.status === response.status }).toEqual({ file, statusMatches: true })
      expect({
        file,
        statusRegistered: spec["x-ellmgate-error-codes"][envelope.error.code]?.statuses.includes(response.status),
      }).toEqual({
        file,
        statusRegistered: true,
      })
      return
    }
    const schema = jsonSchemaOf(found.response, "application/json") ?? jsonSchemaOf(found.response, "text/event-stream")
    if (schema === undefined) {
      expect({ file, body: response.body }).toEqual({ file, body: undefined })
      return
    }
    expect({ file, issues: validator.validate(schema, response.body) }).toEqual({ file, issues: [] })
  }
})
