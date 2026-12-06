import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { guardEnv } from "../git"

const RootManifest = z.object({ packageManager: z.string().regex(/^bun@\d+\.\d+\.\d+$/) }).passthrough()

export function expectedBunVersion(root: string): string {
  const manifest = RootManifest.parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")))
  return manifest.packageManager.slice("bun@".length)
}

export function bunVersionProblem(root: string, actual: string = Bun.version): string | null {
  const expected = expectedBunVersion(root)
  if (Bun.semver.satisfies(actual, `^${expected}`)) return null
  return `Bun ${actual} does not satisfy ^${expected} from package.json packageManager; install Bun ${expected}`
}

export function runAffectedTypecheck(root: string): boolean {
  const result = spawnSync(process.execPath, ["turbo", "typecheck", "--filter=...[origin/main]"], {
    cwd: root,
    env: guardEnv({ TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" }),
    stdio: "inherit",
  })
  return result.status === 0
}
