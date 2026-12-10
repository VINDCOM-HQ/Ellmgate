import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import z from "zod"
import {
  EXCHANGES_PATH,
  ROUTES_PATH,
  SCHEMA_PATH,
  routesDocument,
  schemaDocument,
} from "../../scripts/internal-api-contract"
import { ConsoleGatewayContract } from "./console-gateway"
import { InternalRoute } from "./route"
import { ErrorResponse } from "../http/error-body"
import { numericTimestampFields } from "../testing/timestamp-contract"

const Exchange = z.strictObject({
  params: z.record(z.string(), z.string()).optional(),
  query: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  request: z.unknown().optional(),
  response: z.unknown().optional(),
  refusals: z.record(z.string(), ErrorResponse).optional(),
})

const ExchangeDocument = z.strictObject({
  version: z.literal(1),
  description: z.string(),
  exchanges: z.record(z.string(), Exchange),
})

const CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/

const INGEST_ROUTES = new Set([
  "gateway.audit",
  "gateway.dlpEvent",
  "gateway.requestLog",
  "gateway.traceSpans",
  "gateway.logs",
  "gateway.auditDroppedEvents",
  "gateway.sessionCryptoAuditEvents",
  "gateway.sessionDeleteAuditEvents",
  "gateway.sessionDownloadAuditEvents",
  "gateway.sessionRetentionAuditEvents",
  "gateway.toolApprovalAuditEvents",
  "gateway.usageProvisionalAuditEvents",
  "gateway.webAccessEvents",
  "gateway.mcpToolCalls",
  "gateway.canaryTrips",
  "gateway.deviceRefusals",
  "gateway.deviceRefusals.heartbeat",
  "gateway.quota.record",
])

const CREATED_ROUTES = new Set([
  "gateway.sessionExports.register",
  "gateway.integrationKeyRotations.create",
  "gateway.evals.runs.results",
  "gateway.quota.reserve",
  "gateway.integrationKeys.budgetReserve",
])
const IDEMPOTENT_ROUTES = new Set([
  ...INGEST_ROUTES,
  "gateway.integrationKeyRotations.create",
  "gateway.sessionExports.register",
  "gateway.quota.reserve",
  "gateway.integrationKeys.budgetReserve",
])

const NON_NOUN_SEGMENTS = [
  /\/by-[a-z-]+(\/|$)/,
  /\/default(\/|$)/,
  /\/selectable(\/|$)/,
  /-audit(\/|$)/,
  /\/web-category-pack\//,
]

const exchanges = ExchangeDocument.parse(JSON.parse(readFileSync(EXCHANGES_PATH, "utf8"))).exchanges

function exchangeFor(id: string): z.infer<typeof Exchange> {
  const exchange = exchanges[id]
  if (!exchange) throw new Error(`no exchange fixture for ${id}`)
  return exchange
}

describe("console and gateway internal contract", () => {
  it("keeps the generated route catalogue and JSON Schema current", () => {
    expect(readFileSync(ROUTES_PATH, "utf8")).toBe(routesDocument())
    expect(readFileSync(SCHEMA_PATH, "utf8")).toBe(schemaDocument())
  })

  it("gives every route a unique id and a unique method and path", () => {
    const ids = ConsoleGatewayContract.routes.map((route) => route.id)
    const endpoints = ConsoleGatewayContract.routes.map((route) => `${route.method} ${route.path}`)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(endpoints).size).toBe(endpoints.length)
  })

  it("homes every route under /internal/v1/<caller> on the callee and never names the tenant", () => {
    for (const route of ConsoleGatewayContract.routes) {
      expect(route.path.startsWith(InternalRoute.prefixFor(route.caller))).toBe(true)
      expect(route.caller).not.toBe(route.callee)
      expect(route.path).not.toMatch(/tenant/i)
      expect(InternalRoute.parameterNames(route.path).every((name) => /^[a-z][A-Za-z0-9]*$/.test(name))).toBe(true)
    }
  })

  it("names every path parameter after the resource it carries, never a bare id", () => {
    const bare = ConsoleGatewayContract.routes
      .filter((route) => InternalRoute.parameterNames(route.path).includes("id"))
      .map((route) => `${route.method} ${route.path}`)
    expect(bare).toEqual([])
  })

  it("has exactly one exchange fixture per route", () => {
    const ids = ConsoleGatewayContract.routes.map((route) => route.id).sort()
    expect(Object.keys(exchanges).sort()).toEqual(ids)
  })

  it("parses every exchange with the route's schemas", () => {
    for (const route of ConsoleGatewayContract.routes) {
      const exchange = exchangeFor(route.id)
      expect(Object.keys(exchange.params ?? {}).sort()).toEqual([...InternalRoute.parameterNames(route.path)].sort())
      if (route.query) expect(route.query.safeParse(exchange.query ?? {}).success).toBe(true)
      if (route.request) {
        const parsed = route.request.safeParse(exchange.request)
        if (!parsed.success) throw new Error(`${route.id} request: ${parsed.error.message}`)
      } else {
        expect(exchange.request).toBeUndefined()
      }
      if (route.response && exchange.response !== undefined) {
        const parsed = route.response.safeParse(exchange.response)
        if (!parsed.success) throw new Error(`${route.id} response: ${parsed.error.message}`)
      }
      if (route.responseKind === "json" && !route.enterpriseSchema) expect(exchange.response).toBeDefined()
    }
  })

  it("gives every declared refusal code an error exchange, and declares every refusal exchange", () => {
    for (const route of ConsoleGatewayContract.routes) {
      const declared = [...(route.refusals ?? [])].sort()
      const exchanged = Object.keys(exchangeFor(route.id).refusals ?? {}).sort()
      expect({ id: route.id, refusals: exchanged }).toEqual({ id: route.id, refusals: declared })
      for (const [code, body] of Object.entries(exchangeFor(route.id).refusals ?? {})) {
        expect({ id: route.id, code: body.error.code }).toEqual({ id: route.id, code })
        expect(body.error.message).not.toBe(code)
      }
    }
  })

  it("refuses unknown fields on every JSON body", () => {
    for (const route of ConsoleGatewayContract.routes) {
      const exchange = exchangeFor(route.id)
      for (const [schema, sample] of [
        [route.request, exchange.request],
        [route.response, exchange.response],
      ] as const) {
        if (!schema || sample === undefined || Array.isArray(sample) || typeof sample !== "object" || sample === null)
          continue
        const widened = { ...(sample as Record<string, unknown>), unexpectedField: true }
        expect({ id: route.id, accepted: schema.safeParse(widened).success }).toEqual({ id: route.id, accepted: false })
      }
    }
  })

  it("names every house body field and query parameter in camelCase", () => {
    const offenders: string[] = []
    const visit = (node: unknown, where: string): void => {
      if (Array.isArray(node)) {
        node.forEach((item, index) => visit(item, `${where}[${index}]`))
        return
      }
      if (node === null || typeof node !== "object") return
      const record = node as Record<string, unknown>
      const properties = record.properties
      if (properties && typeof properties === "object") {
        for (const key of Object.keys(properties)) {
          if (!CAMEL_CASE.test(key)) offenders.push(`${where}.${key}`)
        }
      }
      for (const [key, value] of Object.entries(record)) visit(value, `${where}/${key}`)
    }
    for (const route of ConsoleGatewayContract.routes) {
      if (route.query) visit(z.toJSONSchema(route.query, { io: "input", unrepresentable: "any" }), `${route.id}.query`)
      if (route.request)
        visit(z.toJSONSchema(route.request, { io: "input", unrepresentable: "any" }), `${route.id}.request`)
      if (route.response && route.responseKind !== "signed-json") {
        visit(z.toJSONSchema(route.response, { io: "output", unrepresentable: "any" }), `${route.id}.response`)
      }
    }
    expect(offenders).toEqual([])
  })

  it("carries every timestamp as an RFC 3339 string, never epoch milliseconds", () => {
    const offenders = ConsoleGatewayContract.routes.flatMap((route) =>
      (
        [
          ["query", route.query, "input"],
          ["request", route.request, "input"],
          ["response", route.response, "output"],
        ] as const
      ).flatMap(([part, schema, io]) =>
        schema
          ? numericTimestampFields(z.toJSONSchema(schema, { io, unrepresentable: "any" }), `${route.id}.${part}`)
          : [],
      ),
    )
    expect(offenders).toEqual([])
  })

  it("wraps every house JSON response in a data envelope", () => {
    for (const route of ConsoleGatewayContract.routes) {
      if (!route.response || route.responseKind === "signed-json") continue
      const schema = z.toJSONSchema(route.response, { io: "output", unrepresentable: "any" }) as {
        properties?: Record<string, unknown>
        required?: string[]
      }
      const keys = Object.keys(schema.properties ?? {}).sort()
      const expected = route.paged ? ["data", "nextCursor"] : ["data"]
      expect({ id: route.id, keys }).toEqual({ id: route.id, keys: expected })
      expect({ id: route.id, required: [...(schema.required ?? [])].sort() }).toEqual({
        id: route.id,
        required: expected,
      })
    }
  })

  it("answers accepted ingest with 202 and a body-less reply with 204", () => {
    for (const route of ConsoleGatewayContract.routes) {
      if (INGEST_ROUTES.has(route.id))
        expect({ id: route.id, status: route.status }).toEqual({ id: route.id, status: 202 })
      if (route.responseKind === "empty")
        expect({ id: route.id, status: route.status }).toEqual({ id: route.id, status: 204 })
      if (CREATED_ROUTES.has(route.id))
        expect({ id: route.id, status: route.status }).toEqual({ id: route.id, status: 201 })
      if (!INGEST_ROUTES.has(route.id) && !CREATED_ROUTES.has(route.id) && route.responseKind !== "empty") {
        expect({ id: route.id, status: route.status }).toEqual({ id: route.id, status: 200 })
      }
    }
  })

  it("marks exactly the routes that honour an Idempotency-Key", () => {
    const marked = ConsoleGatewayContract.routes.filter((route) => route.idempotencyKey).map((route) => route.id)
    expect(marked.filter((id) => !IDEMPOTENT_ROUTES.has(id))).toEqual([])
    expect([...IDEMPOTENT_ROUTES].filter((id) => !marked.includes(id))).toEqual([])
  })

  it("pages the growing session message list by cursor", () => {
    const route = ConsoleGatewayContract.route("console.users.sessions.messages")
    expect(route.paged).toBe(true)
    expect(route.query?.safeParse({ cursor: "c2Vx", limit: "50" }).success).toBe(true)
    expect(route.query?.safeParse({ limit: "0" }).success).toBe(false)
    expect(route.query?.safeParse({ limit: "501" }).success).toBe(false)
    expect(route.query?.safeParse({ offset: "10" }).success).toBe(false)
  })

  it("names every route as a plural noun collection or item, with filters in the query", () => {
    const offenders = ConsoleGatewayContract.routes
      .filter((route) => NON_NOUN_SEGMENTS.some((pattern) => pattern.test(route.path)))
      .map((route) => `${route.method} ${route.path}`)
    expect(offenders).toEqual([])
  })

  it("filters personas, MCP OAuth clients and MCP access by query parameters", () => {
    const personas = ConsoleGatewayContract.route("gateway.personas.list")
    expect(personas.path).toBe("/internal/v1/gateway/personas")
    expect(personas.query?.safeParse({ name: "reviewer" }).success).toBe(true)
    expect(personas.query?.safeParse({ selectable: "true" }).success).toBe(true)
    expect(personas.query?.safeParse({ selectable: "yes" }).success).toBe(false)
    expect(personas.query?.safeParse({ app: "tui" }).success).toBe(false)
    const defaultPersona = ConsoleGatewayContract.route("gateway.defaultPersona")
    expect(defaultPersona.path).toBe("/internal/v1/gateway/default-persona")
    const oauthClients = ConsoleGatewayContract.route("gateway.mcpOauthClients.list")
    expect(oauthClients.path).toBe("/internal/v1/gateway/mcp-oauth-clients")
    expect(oauthClients.query?.safeParse({ serverName: "github" }).success).toBe(true)
    expect(oauthClients.query?.safeParse({}).success).toBe(false)
    const client = {
      id: "11111111-1111-4111-8111-111111111111",
      label: "Jira",
      issuer: "https://auth.example.test",
      registrationMode: "pre_registered",
      clientId: "ellmgate",
      tokenEndpointAuthMethod: "none",
      cimdDocumentUrl: null,
      redirectUri: "https://gateway.example.test/mcp/oauth/callback",
      defaultScopes: [],
      supportsRefreshToken: true,
      enabled: true,
      serverUrl: "https://mcp.example.test/jira",
      mcpServerId: "22222222-2222-4222-8222-222222222222",
    }
    for (const gatewayUrl of ["https://gateway.example.com", "http://gateway.corp.internal:8787"]) {
      expect(oauthClients.response?.safeParse({ data: [{ ...client, gatewayUrl }] }).success, gatewayUrl).toBe(true)
    }
    for (const gatewayUrl of [
      undefined,
      "",
      "https://gateway.example.com/",
      "https://gateway.example.com/v1",
      "https://gateway.example.com?x=1",
      "https://user:pw@gateway.example.com",
      "ftp://gateway.example.com",
      "javascript:alert(1)",
    ]) {
      expect(oauthClients.response?.safeParse({ data: [{ ...client, gatewayUrl }] }).success, String(gatewayUrl)).toBe(
        false,
      )
    }
    const access = ConsoleGatewayContract.route("gateway.mcpAccess")
    expect(access.query?.safeParse({ personaName: "build" }).success).toBe(true)
    expect(
      access.query?.safeParse({ personaName: "build", integrationAccessKeyId: "0b0a3f2e-5d4c-4b3a-9f8e-7d6c5b4a3f2e" })
        .success,
    ).toBe(true)
    expect(access.query?.safeParse({ integrationAccessKeyId: "not-a-uuid", personaName: "build" }).success).toBe(false)
    expect(access.query?.safeParse({}).success).toBe(true)
    expect(access.query?.safeParse({ "x-agent-persona-name": "build" }).success).toBe(false)
    expect(access.query?.safeParse({ personaName: "p".repeat(129) }).success).toBe(false)
  })

  it("replaces the observed MCP catalogue with PUT", () => {
    const route = ConsoleGatewayContract.route("gateway.mcpServers.observedCatalogue")
    expect(route.method).toBe("PUT")
    expect(route.status).toBe(200)
  })

  it("builds encoded paths and refuses a missing parameter", () => {
    const route = ConsoleGatewayContract.route("gateway.personas.byId")
    expect(InternalRoute.pathFor(route, { personaId: "a/b c" })).toBe("/internal/v1/gateway/personas/a%2Fb%20c")
    expect(() => InternalRoute.pathFor(route, {})).toThrow()
    expect(
      InternalRoute.urlFor(
        "http://console.internal:3000/",
        ConsoleGatewayContract.route("gateway.defaultPersona"),
        {},
        {
          app: "tui",
        },
      ),
    ).toBe("http://console.internal:3000/internal/v1/gateway/default-persona?app=tui")
  })

  it("rejects a route outside its caller's prefix or a GET with a body", () => {
    expect(() =>
      InternalRoute.define({
        id: "bad.prefix",
        caller: "gateway",
        callee: "console",
        method: "GET",
        path: "/api/v1/internal/gateway/license",
        responseKind: "empty",
      }),
    ).toThrow()
    expect(() =>
      InternalRoute.define({
        id: "bad.body",
        caller: "console",
        callee: "gateway",
        method: "DELETE",
        path: "/internal/v1/console/x",
        request: z.object({}),
        responseKind: "empty",
      }),
    ).toThrow()
  })
})
