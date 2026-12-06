import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { ControlCase } from "../case/schema"
import { insideHome } from "../engine/fixture"

function profilePath(workspace: string, path: string): string {
  return insideHome(dirname(resolve(workspace)), path)
}

export function clearEngineFiles(checks: readonly ControlCase.EngineFileCheck[], workspace: string): void {
  for (const check of checks) rmSync(profilePath(workspace, check.path), { force: true })
}

export function engineFileFailures(
  checks: readonly ControlCase.EngineFileCheck[],
  workspace: string,
  render: (text: string) => string,
): string[] {
  return checks.flatMap((check) => {
    const target = profilePath(workspace, check.path)
    const exists = existsSync(target)
    if (exists !== check.exists)
      return [`the engine profile file ${check.path} ${exists ? "exists" : "does not exist"} after the turn`]
    if (!exists || check.includes === undefined) return []
    const wanted = render(check.includes)
    return readFileSync(target, "utf8").includes(wanted)
      ? []
      : [`the engine profile file ${check.path} does not include ${JSON.stringify(check.includes)}`]
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function setPath(document: unknown, path: readonly string[], value: unknown): unknown {
  const [head, ...rest] = path
  if (head === undefined) return value
  if (Array.isArray(document) && /^\d+$/.test(head)) {
    const index = Number(head)
    if (index >= document.length) throw new Error(`there is no item ${head} to set`)
    return document.map((item, at) => (at === index ? setPath(item, rest, value) : item))
  }
  if (!isRecord(document)) throw new Error(`there is no object at ${head} to set a field in`)
  if (rest.length > 0 && !(head in document)) throw new Error(`there is no field ${head} to set inside`)
  return { ...document, [head]: setPath(document[head], rest, value) }
}

export function changeEngineFile(step: ControlCase.EngineFileStep, workspace: string): string[] {
  const label = `engine file ${step.engineFile}`
  const target = profilePath(workspace, step.engineFile)
  if (step.remove === true) {
    if (!existsSync(target)) return [`${label} does not exist to remove`]
    rmSync(target, { force: true })
    return []
  }
  if (step.jsonSet === undefined) return []
  if (!existsSync(target)) return [`${label} does not exist to change`]
  try {
    const document: unknown = JSON.parse(readFileSync(target, "utf8"))
    const changed = step.jsonSet.reduce<unknown>(
      (current, set) => setPath(current, set.path.split("."), set.value),
      document,
    )
    writeFileSync(target, JSON.stringify(changed))
    return []
  } catch (error) {
    return [`${label} could not be changed: ${error instanceof Error ? error.message : String(error)}`]
  }
}
