import { readFileSync } from "node:fs"
import { join } from "node:path"

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..")

export const GATEWAY_RESOLVED_ACCESS_SOURCE = "packages/gateway/crates/core/src/mcp.rs"
export const GATEWAY_ENDPOINT_CONTRACT = "packages/sdk/contract/mcp-gateway-endpoints.contract.json"

export function readRepoFile(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf-8")
}

function toCamelCase(field: string): string {
  return field.replace(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase())
}

export function gatewayStructFields(source: string, structName: string): string[] {
  const declaration = new RegExp(`pub struct ${structName}\\s*\\{`).exec(source)
  if (declaration === null) {
    throw new Error(`${structName} is no longer declared in ${GATEWAY_RESOLVED_ACCESS_SOURCE}`)
  }
  const bodyStart = declaration.index + declaration[0].length
  const bodyEnd = source.indexOf("\n}", bodyStart)
  if (bodyEnd === -1) {
    throw new Error(`could not read the body of ${structName} in ${GATEWAY_RESOLVED_ACCESS_SOURCE}`)
  }
  const body = source.slice(bodyStart, bodyEnd)
  const fields = [...body.matchAll(/^\s*pub\s+([a-z0-9_]+)\s*:/gm)].map((match) => toCamelCase(match[1]!))
  if (fields.length === 0) {
    throw new Error(`${structName} declared no public fields in ${GATEWAY_RESOLVED_ACCESS_SOURCE}`)
  }
  return fields
}

export function gatewayStructRenamesToCamelCase(source: string, structName: string): boolean {
  const declaration = new RegExp(`((?:#\\[[^\\]]*\\]\\s*)*)pub struct ${structName}\\s*\\{`).exec(source)
  return declaration !== null && declaration[1]!.includes('rename_all = "camelCase"')
}

export interface GatewayEndpointContract {
  readonly version: number
  readonly policyNameNote: string
  readonly wireNameNote: string
  readonly toolDeniedCode: string
  readonly definitionDriftCode: string
}

export function readGatewayEndpointContract(): GatewayEndpointContract {
  const contract = JSON.parse(readRepoFile(GATEWAY_ENDPOINT_CONTRACT)) as {
    version: number
    endpoints: {
      inventory: { response: { notes: { policyName: string; wireName: string } } }
    }
    failures: { condition: string; ellmgateErrorCode: string | null }[]
  }
  const codes = contract.failures.map((failure) => failure.ellmgateErrorCode)
  return {
    version: contract.version,
    policyNameNote: contract.endpoints.inventory.response.notes.policyName,
    wireNameNote: contract.endpoints.inventory.response.notes.wireName,
    toolDeniedCode: codes.includes("mcp_tool_denied") ? "mcp_tool_denied" : "",
    definitionDriftCode: codes.includes("mcp_definition_drift") ? "mcp_definition_drift" : "",
  }
}
