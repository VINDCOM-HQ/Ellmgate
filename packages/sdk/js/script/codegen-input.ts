import { z } from "zod"

export const CLIENT_HEADER = "x-ellmgate-client"
export const WORKSPACE_HEADER = "x-ellmgate-workspace"
const HANDSHAKE_HEADERS: ReadonlySet<string> = new Set([CLIENT_HEADER, WORKSPACE_HEADER])
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const

const Parameter = z.looseObject({ $ref: z.string().optional(), name: z.string().optional(), in: z.string().optional() })
const Operation = z.looseObject({ parameters: z.array(Parameter).optional() })
const PathItem = z.record(z.string(), z.unknown())

export const Contract = z.looseObject({
  openapi: z.string(),
  info: z.looseObject({ version: z.literal("1"), "x-ellmgate-api-revision": z.number().int().min(1) }),
  paths: z.record(z.string(), PathItem),
  components: z.looseObject({ parameters: z.record(z.string(), Parameter) }),
  "x-ellmgate-error-codes": z.record(z.string(), z.object({ statuses: z.array(z.number().int()) })),
})
export type Contract = z.infer<typeof Contract>

const VersionFile = z.looseObject({ product: z.string().regex(/^[A-Za-z0-9.+-]+$/) })

type ParameterEntry = z.infer<typeof Parameter>

export function parseContract(value: unknown): Contract {
  return Contract.parse(value)
}

function headerComponentNames(contract: Contract): Set<string> {
  return new Set(
    Object.entries(contract.components.parameters)
      .filter(([, parameter]) => parameter.in === "header" && HANDSHAKE_HEADERS.has(parameter.name ?? ""))
      .map(([name]) => name),
  )
}

function isHandshakeParameter(parameter: ParameterEntry, components: Set<string>): boolean {
  if (parameter.$ref) return components.has(parameter.$ref.split("/").at(-1) ?? "")
  return parameter.in === "header" && HANDSHAKE_HEADERS.has(parameter.name ?? "")
}

function withoutHandshake(operation: unknown, components: Set<string>): unknown {
  const parsed = Operation.safeParse(operation)
  if (!parsed.success || !parsed.data.parameters) return operation
  return {
    ...parsed.data,
    parameters: parsed.data.parameters.filter((parameter) => !isHandshakeParameter(parameter, components)),
  }
}

function strippedPathItem(item: Record<string, unknown>, components: Set<string>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(item).map(([key, value]) =>
      (METHODS as readonly string[]).includes(key) ? [key, withoutHandshake(value, components)] : [key, value],
    ),
  )
}

export function codegenInput(contract: Contract): Contract {
  const components = headerComponentNames(contract)
  return {
    ...contract,
    paths: Object.fromEntries(
      Object.entries(contract.paths).map(([route, item]) => [route, strippedPathItem(item, components)]),
    ),
    components: {
      ...contract.components,
      parameters: Object.fromEntries(
        Object.entries(contract.components.parameters).filter(([name]) => !components.has(name)),
      ),
    },
  }
}

function errorStatuses(contract: Contract): string {
  const entries = Object.entries(contract["x-ellmgate-error-codes"])
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, { statuses }]) => `  ${code}: [${statuses.join(", ")}],`)
  return `{\n${entries.join("\n")}\n}`
}

export function contractConstants(contract: Contract, versionFile: unknown): string {
  const product = VersionFile.parse(versionFile).product
  return [
    `export const ENGINE_API_VERSION = ${Number(contract.info.version)}`,
    `export const ENGINE_API_REVISION = ${contract.info["x-ellmgate-api-revision"]}`,
    `export const PRODUCT_VERSION = ${JSON.stringify(product)}`,
    `export const ENGINE_ERROR_STATUSES = ${errorStatuses(contract)} as const satisfies Record<string, readonly number[]>`,
    `export type EngineErrorCode = keyof typeof ENGINE_ERROR_STATUSES`,
    "",
  ].join("\n")
}
