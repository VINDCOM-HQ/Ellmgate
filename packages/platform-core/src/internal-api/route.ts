import z from "zod"

export namespace InternalRoute {
  export const CONSOLE = "console"
  export const GATEWAY = "gateway"
  export const Service = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
  export type Service = z.infer<typeof Service>

  export const Method = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"])
  export type Method = z.infer<typeof Method>

  export const BodyKind = z.enum(["json", "bytes", "signed-json", "event-stream-or-json", "empty"])
  export type BodyKind = z.infer<typeof BodyKind>

  export const SuccessStatus = z.union([z.literal(200), z.literal(201), z.literal(202), z.literal(204)])
  export type SuccessStatus = z.infer<typeof SuccessStatus>

  export interface DefinitionInput {
    readonly id: string
    readonly caller: Service
    readonly callee: Service
    readonly method: Method
    readonly path: string
    readonly query?: z.ZodType
    readonly request?: z.ZodType
    readonly response?: z.ZodType
    readonly responseKind: BodyKind
    readonly enterpriseSchema?: string
    readonly status?: SuccessStatus
    readonly paged?: boolean
    readonly idempotencyKey?: boolean
    readonly refusals?: readonly string[]
  }

  export interface Definition extends DefinitionInput {
    readonly status: SuccessStatus
    readonly paged: boolean
    readonly idempotencyKey: boolean
  }

  export type ServiceTarget =
    | { readonly status: "configured"; readonly baseUrl: string; readonly authorization: string }
    | { readonly status: "not_configured" }
    | { readonly status: "misconfigured" }

  export const PATH_PREFIX = "/internal/v1/"

  const PARAMETER = /\{([A-Za-z][A-Za-z0-9]*)\}/g

  export function prefixFor(caller: Service): string {
    return `${PATH_PREFIX}${caller}/`
  }

  export function define(definition: DefinitionInput): Definition {
    if (!definition.path.startsWith(prefixFor(definition.caller))) {
      throw new Error(`internal route ${definition.id} must live under ${prefixFor(definition.caller)}`)
    }
    if (definition.responseKind === "json" && !definition.response && !definition.enterpriseSchema) {
      throw new Error(`internal route ${definition.id} answers JSON but has no response schema`)
    }
    if ((definition.method === "GET" || definition.method === "DELETE") && definition.request) {
      throw new Error(`internal route ${definition.id} is ${definition.method} and cannot carry a body`)
    }
    const status = definition.status ?? (definition.responseKind === "empty" ? 204 : 200)
    if ((status === 204) !== (definition.responseKind === "empty")) {
      throw new Error(`internal route ${definition.id} answers 204 exactly when it has no body`)
    }
    if (definition.idempotencyKey && definition.method !== "POST") {
      throw new Error(`internal route ${definition.id} takes an Idempotency-Key only on POST`)
    }
    return {
      ...definition,
      status,
      paged: definition.paged ?? false,
      idempotencyKey: definition.idempotencyKey ?? false,
    }
  }

  export function parameterNames(path: string): readonly string[] {
    return Array.from(path.matchAll(PARAMETER), (match) => match[1] ?? "")
  }

  export function pathFor(definition: Definition, parameters: Readonly<Record<string, string>> = {}): string {
    return definition.path.replace(PARAMETER, (_, name: string) => {
      const value = parameters[name]
      if (value === undefined || value === "") {
        throw new Error(`internal route ${definition.id} needs the path parameter ${name}`)
      }
      return encodeURIComponent(value)
    })
  }

  export function urlFor(
    baseUrl: string,
    definition: Definition,
    parameters: Readonly<Record<string, string>> = {},
    query: Readonly<Record<string, string>> = {},
  ): string {
    const url = new URL(`${baseUrl.replace(/\/+$/, "")}${pathFor(definition, parameters)}`)
    const search = new URLSearchParams(query)
    url.search = search.toString()
    return url.toString()
  }

  export interface CatalogueEntry {
    readonly id: string
    readonly caller: Service
    readonly callee: Service
    readonly method: Method
    readonly path: string
    readonly query: boolean
    readonly request: boolean
    readonly responseKind: BodyKind
    readonly status: SuccessStatus
    readonly paged: boolean
    readonly idempotencyKey: boolean
    readonly enterpriseSchema: string | null
    readonly refusals?: readonly string[]
  }

  export function catalogueEntry(definition: Definition): CatalogueEntry {
    return {
      id: definition.id,
      caller: definition.caller,
      callee: definition.callee,
      method: definition.method,
      path: definition.path,
      query: definition.query !== undefined,
      request: definition.request !== undefined,
      responseKind: definition.responseKind,
      status: definition.status,
      paged: definition.paged,
      idempotencyKey: definition.idempotencyKey,
      enterpriseSchema: definition.enterpriseSchema ?? null,
      ...(definition.refusals && definition.refusals.length > 0 ? { refusals: [...definition.refusals] } : {}),
    }
  }
}
