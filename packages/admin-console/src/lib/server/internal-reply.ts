import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import type { z } from "zod"
import { parseInput } from "#lib/server/api-utils.ts"

const NO_STORE = "no-store"

function contractRoute(routeId: string): InternalRoute.Definition {
  const route = ConsoleGatewayContract.route(routeId)
  if (route.callee !== InternalRoute.Service.enum.console || !route.response) {
    throw new Error(`internal route ${routeId} has no console reply schema`)
  }
  return route
}

export function internalReply(
  routeId: string,
  body: unknown,
  status?: InternalRoute.SuccessStatus,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const route = contractRoute(routeId)
  const parsed = route.response?.parse(body)
  return Response.json(parsed, {
    status: status ?? route.status,
    headers: { ...headers, "Cache-Control": NO_STORE },
  })
}

export function internalData(
  routeId: string,
  data: unknown,
  status?: InternalRoute.SuccessStatus,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return internalReply(routeId, { data }, status, headers)
}

export function internalEnterpriseData<T>(
  routeId: string,
  schema: z.ZodType<T>,
  data: unknown,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const route = ConsoleGatewayContract.route(routeId)
  if (route.callee !== InternalRoute.Service.enum.console || route.responseKind !== "json" || !route.enterpriseSchema) {
    throw new Error(`internal route ${routeId} has no Enterprise console reply`)
  }
  return Response.json(
    { data: schema.parse(data) },
    { status: route.status, headers: { ...headers, "Cache-Control": NO_STORE } },
  )
}

export function internalNoContent(routeId: string): Response {
  const route = ConsoleGatewayContract.route(routeId)
  if (route.callee !== InternalRoute.Service.enum.console || route.responseKind !== "empty") {
    throw new Error(`internal route ${routeId} has no empty console reply`)
  }
  return new Response(null, { status: route.status, headers: { "Cache-Control": NO_STORE } })
}

export function internalQuery<T>(routeId: string, schema: z.ZodType<T>, url: URL): T {
  const route = ConsoleGatewayContract.route(routeId)
  if (route.query !== schema) throw new Error(`internal route ${routeId} does not take this query schema`)
  const raw = Object.fromEntries(
    [...new Set(url.searchParams.keys())].map((key) => {
      const values = url.searchParams.getAll(key)
      return [key, values.length === 1 ? values[0] : values]
    }),
  )
  return parseInput(schema, raw)
}
