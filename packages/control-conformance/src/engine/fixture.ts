import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, dirname, isAbsolute, relative, resolve, sep } from "node:path"
import type { ControlCase } from "../case/schema"

export type EngineFixture = ControlCase.EngineProfile

export const NO_FIXTURE: EngineFixture = { files: [], pathDirs: [], env: {} }

export const LOCAL_CONFIG_VARIABLE = "ELLMGATE_CONFIG_CONTENT"
export const PERMISSION_OVERRIDE_VARIABLE = "ELLMGATE_PERMISSION"

export function fixtureKey(fixture: EngineFixture): string {
  const isEmpty =
    fixture.files.length === 0 &&
    fixture.pathDirs.length === 0 &&
    Object.keys(fixture.env).length === 0 &&
    fixture.localConfig === undefined &&
    fixture.permissionOverride === undefined
  return isEmpty ? "" : JSON.stringify(fixture)
}

function overrideEnv(fixture: EngineFixture): Record<string, string> {
  return {
    ...(fixture.localConfig === undefined ? {} : { [LOCAL_CONFIG_VARIABLE]: JSON.stringify(fixture.localConfig) }),
    ...(fixture.permissionOverride === undefined
      ? {}
      : { [PERMISSION_OVERRIDE_VARIABLE]: JSON.stringify(fixture.permissionOverride) }),
  }
}

export function insideHome(home: string, path: string): string {
  const target = resolve(home, ...path.split("/"))
  const rel = relative(resolve(home), target)
  if (rel.length === 0 || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error(`the engine fixture path ${path} leaves the engine profile`)
  return target
}

export function readProfileFile(workspace: string, path: string): string | null {
  const target = insideHome(dirname(resolve(workspace)), path)
  return existsSync(target) ? readFileSync(target, "utf8") : null
}

export function writeEngineFixture(home: string, fixture: EngineFixture): void {
  for (const file of fixture.files) {
    const target = insideHome(home, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.content)
  }
  for (const dir of fixture.pathDirs) mkdirSync(insideHome(home, dir), { recursive: true })
}

const PATH_NAMES = ["PATH", "Path"] as const

export function fixtureEnv(
  home: string,
  fixture: EngineFixture,
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const dirs = fixture.pathDirs.map((dir) => insideHome(home, dir))
  const present = PATH_NAMES.filter((name) => inherited[name] !== undefined)
  const names = present.length === 0 ? ["PATH"] : present
  const pathEnv =
    dirs.length === 0
      ? {}
      : Object.fromEntries(
          names.map((name) => [
            name,
            [...dirs, inherited[name] ?? ""].filter((part) => part.length > 0).join(delimiter),
          ]),
        )
  const env = Object.fromEntries(
    Object.entries(fixture.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  )
  return { ...env, ...overrideEnv(fixture), ...pathEnv }
}
