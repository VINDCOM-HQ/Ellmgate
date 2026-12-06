import { $ } from "bun"
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"

export const SHARED_SSE_SPECIFIER = "@ellmgate-ai/util/sse"
export const VENDORED_SSE_DIR = "vendor"
export const VENDORED_SSE_FILE = "sse.js"
export const PUBLISHED_FILES = ["LICENSE", "THIRD_PARTY_NOTICES.txt"] as const

const SOURCE_EXPORT = /^\.\/src\/(.+)\.ts$/

const WorkspaceManifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  license: z.string().min(1),
  type: z.literal("module"),
  exports: z.record(z.string(), z.string().regex(SOURCE_EXPORT)),
  dependencies: z.record(z.string(), z.string()),
})

const RootManifest = z.object({ catalog: z.record(z.string(), z.string()) })

export type PublishManifest = {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly type: "module"
  readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>>
  readonly dependencies: Readonly<Record<string, string>>
}

function emittedFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return emittedFiles(full)
    return entry.name.endsWith(".js") || entry.name.endsWith(".d.ts") ? [full] : []
  })
}

export function vendoredSseSpecifier(outDir: string, file: string): string {
  const relative = path.relative(path.dirname(file), path.join(outDir, VENDORED_SSE_DIR, VENDORED_SSE_FILE))
  const posix = relative.split(path.sep).join("/")
  return posix.startsWith(".") ? posix : `./${posix}`
}

export function rewriteSharedSseImports(source: string, specifier: string): string {
  return source
    .replaceAll(`"${SHARED_SSE_SPECIFIER}"`, `"${specifier}"`)
    .replaceAll(`'${SHARED_SSE_SPECIFIER}'`, `'${specifier}'`)
}

export function publishManifest(workspace: unknown, root: unknown, dropped: readonly string[]): PublishManifest {
  const manifest = WorkspaceManifest.parse(workspace)
  const catalog = RootManifest.parse(root).catalog
  const dependencies = Object.entries(manifest.dependencies)
    .filter(([name]) => !dropped.includes(name))
    .map(([name, range]) => {
      if (range.startsWith("workspace:")) throw new Error(`${name} is a workspace package and cannot be published`)
      if (range !== "catalog:") return [name, range] as const
      const pinned = catalog[name]
      if (!pinned) throw new Error(`${name} has no catalog version`)
      return [name, pinned] as const
    })
  const exports = Object.fromEntries(
    Object.entries(manifest.exports).map(([key, source]) => {
      const stem = source.replace(SOURCE_EXPORT, "./$1")
      return [key, { types: `${stem}.d.ts`, default: `${stem}.js` }]
    }),
  )
  return {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    type: manifest.type,
    exports,
    dependencies: Object.fromEntries(dependencies),
  }
}

export function sharedSseImporters(outDir: string): string[] {
  return emittedFiles(outDir).filter((file) => readFileSync(file, "utf8").includes(SHARED_SSE_SPECIFIER))
}

export async function vendorSharedSse(outDir: string, sharedSseSource: string): Promise<void> {
  const vendorDir = path.join(outDir, VENDORED_SSE_DIR)
  await $`bun tsc ${sharedSseSource} --declaration --outDir ${vendorDir} --rootDir ${path.dirname(sharedSseSource)} --module nodenext --moduleResolution nodenext --target es2022 --lib es2022,dom --strict --skipLibCheck --types node`
  for (const file of sharedSseImporters(outDir)) {
    writeFileSync(file, rewriteSharedSseImports(readFileSync(file, "utf8"), vendoredSseSpecifier(outDir, file)))
  }
  const left = sharedSseImporters(outDir)
  if (left.length > 0) throw new Error(`the build still imports ${SHARED_SSE_SPECIFIER}: ${left.join(", ")}`)
}

export function writePublishManifest(packageDir: string, rootDir: string, outDir: string): PublishManifest {
  const workspace: unknown = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"))
  const root: unknown = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"))
  const manifest = publishManifest(workspace, root, ["@ellmgate-ai/util"])
  writeFileSync(path.join(outDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  for (const file of PUBLISHED_FILES) copyFileSync(path.join(packageDir, file), path.join(outDir, file))
  return manifest
}
