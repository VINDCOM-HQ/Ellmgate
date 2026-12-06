import z from "zod"
import { ConsoleCalleeApi } from "./console-callee"
import { GatewayCatalogueApi } from "./gateway-catalogue"
import { GatewayIdentityApi } from "./gateway-identity"
import { GatewayPolicyApi } from "./gateway-policy"
import { GatewayRecordsApi } from "./gateway-records"
import { GatewayUsageApi } from "./gateway-usage"
import { InternalRoute } from "./route"

export namespace ConsoleGatewayContract {
  export const VERSION = 1

  export const routes: readonly InternalRoute.Definition[] = [
    ...GatewayIdentityApi.routes,
    ...GatewayPolicyApi.routes,
    ...GatewayCatalogueApi.routes,
    ...GatewayUsageApi.routes,
    ...GatewayRecordsApi.routes,
    ...ConsoleCalleeApi.routes,
  ]

  export function route(id: string): InternalRoute.Definition {
    const found = routes.find((candidate) => candidate.id === id)
    if (!found) throw new Error(`unknown internal route ${id}`)
    return found
  }

  export function catalogue(): readonly InternalRoute.CatalogueEntry[] {
    return routes.map(InternalRoute.catalogueEntry)
  }

  function schemaOf(schema: z.ZodType, io: "input" | "output"): unknown {
    return z.toJSONSchema(schema, { io, unrepresentable: "any", target: "draft-2020-12" })
  }

  export function jsonSchema(): Record<string, unknown> {
    const definitions: Record<string, unknown> = {}
    for (const definition of routes) {
      if (definition.query) definitions[`${definition.id}.query`] = schemaOf(definition.query, "input")
      if (definition.request) definitions[`${definition.id}.request`] = schemaOf(definition.request, "input")
      if (definition.response) definitions[`${definition.id}.response`] = schemaOf(definition.response, "output")
    }
    return {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "urn:ellmgate:internal-api:console-gateway:v1",
      title: "Ellmgate console and gateway internal API",
      $defs: definitions,
    }
  }
}
