import { MANIFEST_API_VERSION } from "./schema"

export interface OpenApiImportOptions {
  name?: string
  baseUrlOverride?: string
}

export interface OpenApiImportResult {
  manifest: Record<string, unknown>
  warnings: string[]
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function toPluginName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "imported-plugin"
}

function splitWords(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-zA-Z])([0-9])/g, "$1_$2")
}

function toToolName(raw: string): string {
  const cleaned = splitWords(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  const withPrefix = /^[a-z0-9]/.test(cleaned) ? cleaned : `op_${cleaned}`
  return (withPrefix.length > 0 ? withPrefix : "operation").slice(0, 64)
}

function toIdentifier(raw: string): string {
  const cleaned = splitWords(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return /^[a-z0-9]/.test(cleaned) ? cleaned : `p_${cleaned}`
}

function mapType(schemaType: unknown): "string" | "number" | "integer" | "boolean" {
  if (schemaType === "integer") return "integer"
  if (schemaType === "number") return "number"
  if (schemaType === "boolean") return "boolean"
  return "string"
}

function resolveServerUrl(doc: JsonObject, override: string | undefined, warnings: string[]): string | undefined {
  if (override) return override
  const servers = doc.servers
  if (!Array.isArray(servers) || servers.length === 0) {
    warnings.push("No servers defined; set the request URL manually.")
    return undefined
  }
  const first = servers[0]
  if (!isObject(first)) return undefined
  let url = asString(first.url)
  if (!url) return undefined
  const variables = first.variables
  if (isObject(variables)) {
    url = url.replace(/\{([^}]+)\}/g, (match, key) => {
      const spec = variables[key]
      const fallback = isObject(spec) ? asString(spec.default) : undefined
      return fallback ?? match
    })
  }
  return url
}

function hostFromUrl(url: string): string | undefined {
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

function collectParameters(
  pathItem: JsonObject,
  operation: JsonObject,
): { location: string; name: string; required: boolean; schema: JsonObject; description?: string }[] {
  const raw = [
    ...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
    ...(Array.isArray(operation.parameters) ? operation.parameters : []),
  ]
  const byKey = new Map<
    string,
    { location: string; name: string; required: boolean; schema: JsonObject; description?: string }
  >()
  for (const entry of raw) {
    if (!isObject(entry)) continue
    const name = asString(entry.name)
    const location = asString(entry.in)
    if (!name || !location) continue
    if (location !== "path" && location !== "query") continue
    byKey.set(`${location}:${name}`, {
      location,
      name,
      required: entry.required === true || location === "path",
      schema: isObject(entry.schema) ? entry.schema : {},
      description: asString(entry.description),
    })
  }
  return [...byKey.values()]
}

function jsonBodyProperties(operation: JsonObject): { properties: JsonObject; required: Set<string> } | undefined {
  const body = operation.requestBody
  if (!isObject(body)) return undefined
  const content = body.content
  if (!isObject(content)) return undefined
  const json = content["application/json"]
  if (!isObject(json)) return undefined
  const schema = json.schema
  if (!isObject(schema) || !isObject(schema.properties)) return undefined
  const required = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [],
  )
  return { properties: schema.properties, required }
}

export function importOpenApi(doc: unknown, options: OpenApiImportOptions = {}): OpenApiImportResult {
  const warnings: string[] = []
  if (!isObject(doc)) {
    throw new Error("OpenAPI document must be an object")
  }
  const info = isObject(doc.info) ? doc.info : {}
  const pluginName = toPluginName(options.name ?? asString(info.title) ?? "imported-plugin")
  const description = asString(info.description) ?? asString(info.title) ?? "Imported from OpenAPI"

  const baseUrl = resolveServerUrl(doc, options.baseUrlOverride, warnings)
  const allowedHosts: string[] = []
  if (baseUrl) {
    const host = hostFromUrl(baseUrl)
    if (host) allowedHosts.push(host)
    else warnings.push(`Could not derive a host from "${baseUrl}"; add allowed hosts manually.`)
  }

  const paths = isObject(doc.paths) ? doc.paths : {}
  const tools: JsonObject[] = []
  const usedToolNames = new Set<string>()

  for (const [path, pathItemRaw] of Object.entries(paths)) {
    if (!isObject(pathItemRaw)) continue
    for (const method of HTTP_METHODS) {
      const operationRaw = pathItemRaw[method]
      if (!isObject(operationRaw)) continue

      const operationId = asString(operationRaw.operationId) ?? `${method}_${path}`
      let toolName = toToolName(operationId)
      if (usedToolNames.has(toolName)) {
        let suffix = 2
        while (usedToolNames.has(`${toolName}_${suffix}`)) suffix += 1
        toolName = `${toolName}_${suffix}`
      }
      usedToolNames.add(toolName)

      const toolDescription =
        asString(operationRaw.summary) ?? asString(operationRaw.description) ?? `${method.toUpperCase()} ${path}`

      const input: JsonObject = {}
      const nameToIdentifier = new Map<string, string>()
      const usedIdentifiers = new Set<string>()

      const registerIdentifier = (name: string): string => {
        let id = toIdentifier(name)
        while (usedIdentifiers.has(id)) id = `${id}_`
        usedIdentifiers.add(id)
        nameToIdentifier.set(name, id)
        return id
      }

      const params = collectParameters(pathItemRaw, operationRaw)
      const query: JsonObject = {}
      for (const param of params) {
        const id = registerIdentifier(param.name)
        const entry: JsonObject = { type: mapType(param.schema.type) }
        if (param.description) entry.description = param.description
        if (param.required) entry.required = true
        if (Array.isArray(param.schema.enum) && param.schema.enum.length > 0) {
          entry.enum = param.schema.enum.map((v) => String(v))
        }
        input[id] = entry
        if (param.location === "query") {
          query[param.name] = `{{ input.${id} | urlencode }}`
        }
      }

      let urlPath = path.replace(/\{([^}]+)\}/g, (_match, rawName: string) => {
        const id = nameToIdentifier.get(rawName) ?? registerIdentifier(rawName)
        if (!input[id]) input[id] = { type: "string", required: true }
        return `{{ input.${id} | urlencode }}`
      })

      const url = baseUrl ? `${baseUrl.replace(/\/$/, "")}${urlPath}` : urlPath

      const request: JsonObject = { method: method.toUpperCase(), url }
      if (Object.keys(query).length > 0) request.query = query

      const bodySpec = jsonBodyProperties(operationRaw)
      if (bodySpec) {
        const bodyObject: JsonObject = {}
        for (const [propName, propSchemaRaw] of Object.entries(bodySpec.properties)) {
          const propSchema = isObject(propSchemaRaw) ? propSchemaRaw : {}
          const id = registerIdentifier(propName)
          const entry: JsonObject = { type: mapType(propSchema.type) }
          if (asString(propSchema.description)) entry.description = asString(propSchema.description)
          if (bodySpec.required.has(propName)) entry.required = true
          if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
            entry.enum = propSchema.enum.map((v) => String(v))
          }
          input[id] = entry
          bodyObject[propName] = `{{ input.${id} }}`
        }
        if (Object.keys(bodyObject).length > 0) request.body = bodyObject
      } else if (method !== "get" && method !== "delete" && isObject(operationRaw.requestBody)) {
        warnings.push(
          `Tool "${toolName}": request body was not application/json with an object schema; add it manually.`,
        )
      }

      const tool: JsonObject = { name: toolName, description: toolDescription, request }
      if (Object.keys(input).length > 0) tool.input = input
      tools.push(tool)
    }
  }

  if (tools.length === 0) {
    warnings.push("No operations were found in the document.")
  }

  const manifest: JsonObject = {
    apiVersion: MANIFEST_API_VERSION,
    name: pluginName,
    description,
    tools,
  }
  if (allowedHosts.length > 0) manifest.allowedHosts = allowedHosts

  return { manifest, warnings }
}
