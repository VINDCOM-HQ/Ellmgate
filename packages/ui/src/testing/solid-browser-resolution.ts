import { readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { z } from "zod"

export const SOLID_SERVER_BUILD_FILTER = /[\\/]solid-js[\\/](?:store[\\/]|web[\\/])?dist[\\/]server\.js$/

const SOLID_PACKAGE_ROOT = /^(.*[\\/]solid-js)[\\/]/
const SOLID_BROWSER_SUBPATHS = [".", "./store", "./web"] as const

const ConditionalTargetSchema = z.object({ import: z.string().min(1) })
const ExportEntrySchema = z.object({ node: ConditionalTargetSchema, browser: ConditionalTargetSchema })
const SolidManifestSchema = z.object({ exports: z.record(z.string(), z.unknown()) })

const browserTargetsByRoot = new Map<string, Map<string, string>>()

function normalise(target: string): string {
  return target.replace(/^\.\//, "")
}

function readBrowserTargets(packageRoot: string): Map<string, string> {
  const cached = browserTargetsByRoot.get(packageRoot)
  if (cached) return cached
  const manifest = SolidManifestSchema.parse(JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")))
  const targets = new Map(
    SOLID_BROWSER_SUBPATHS.map((subpath) => {
      const entry = ExportEntrySchema.parse(manifest.exports[subpath])
      return [normalise(entry.node.import), normalise(entry.browser.import)] as const
    }),
  )
  browserTargetsByRoot.set(packageRoot, targets)
  return targets
}

export function browserBuildForServerBuild(serverBuildPath: string): string {
  const packageRoot = SOLID_PACKAGE_ROOT.exec(serverBuildPath)?.[1]
  if (!packageRoot) throw new Error(`Not a solid-js build path: ${serverBuildPath}`)
  const browserTarget = readBrowserTargets(packageRoot).get(relative(packageRoot, serverBuildPath).split(sep).join("/"))
  if (!browserTarget) throw new Error(`No solid-js browser build mapped for ${serverBuildPath}`)
  return join(packageRoot, browserTarget)
}
