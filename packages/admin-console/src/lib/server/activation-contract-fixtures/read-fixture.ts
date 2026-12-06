import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export function readActivationFixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8"))
}

export function activationFixtureResponse(name: string, status = 200): Response {
  return Response.json(readActivationFixture(name), { status })
}

export function activationFixtureData(name: string): Record<string, unknown> {
  const fixture = readActivationFixture(name)
  if (typeof fixture !== "object" || fixture === null || !("data" in fixture)) {
    throw new Error(`Activation fixture ${name} has no data envelope`)
  }
  const data = fixture.data
  if (typeof data !== "object" || data === null) {
    throw new Error(`Activation fixture ${name} data is not an object`)
  }
  return { ...data }
}
