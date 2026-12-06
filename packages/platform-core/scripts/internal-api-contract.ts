import path from "node:path"
import { ConsoleGatewayContract } from "../src/internal-api/console-gateway"

export const CONTRACT_DIR = path.join(import.meta.dir, "..", "test", "fixtures", "internal-api")
export const ROUTES_PATH = path.join(CONTRACT_DIR, "console-gateway.routes.json")
export const SCHEMA_PATH = path.join(CONTRACT_DIR, "console-gateway.schema.json")
export const EXCHANGES_PATH = path.join(CONTRACT_DIR, "console-gateway.exchanges.json")

const GENERATED_BY = "packages/platform-core/scripts/internal-api-contract.ts"

function serialise(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export function routesDocument(): string {
  return serialise({
    version: ConsoleGatewayContract.VERSION,
    generatedBy: GENERATED_BY,
    routes: ConsoleGatewayContract.catalogue(),
  })
}

export function schemaDocument(): string {
  return serialise({ ...ConsoleGatewayContract.jsonSchema(), "x-generated-by": GENERATED_BY })
}

if (import.meta.main) {
  await Bun.write(ROUTES_PATH, routesDocument())
  await Bun.write(SCHEMA_PATH, schemaDocument())
  process.stdout.write(`wrote ${ROUTES_PATH}\nwrote ${SCHEMA_PATH}\n`)
}
