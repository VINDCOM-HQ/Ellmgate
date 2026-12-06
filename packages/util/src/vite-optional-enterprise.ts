import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"

const SAFE_RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@/-]+$/

const EditionsManifest = z.object({
  enterprise: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      npm: z.string().nullable(),
      path: z.string().regex(SAFE_RELATIVE_PATH).optional(),
      svelte: z.boolean().optional(),
      webui: z.boolean().optional(),
    }),
  ),
})

export type EnterpriseUiSurface = "svelte" | "webui"

export type EnterpriseUiEntry = { readonly npm: string; readonly path: string }

export type EnterpriseSvelteEntry = EnterpriseUiEntry

export const UNAVAILABLE_ENTERPRISE_MODULE_PREFIX = "\0ellmgate-enterprise-unavailable:"

export const UNAVAILABLE_ENTERPRISE_MODULE_CODE =
  'throw new Error("This module is part of the Enterprise edition and is not installed.")\n'

export type EnterpriseResolveResult = { id: string } | null

export interface EnterpriseResolveContext {
  resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<EnterpriseResolveResult>
}

export interface OptionalEnterprisePlugin {
  name: string
  enforce: "pre"
  resolveId(
    this: EnterpriseResolveContext,
    source: string,
    importer: string | undefined,
  ): Promise<EnterpriseResolveResult | string | null>
  load(id: string): string | null
}

export function parseEnterpriseNpmSpecifiers(manifestJson: string): readonly string[] {
  const manifest = EditionsManifest.parse(JSON.parse(manifestJson))
  return manifest.enterprise.flatMap((entry) => (entry.kind === "npm" && entry.npm ? [entry.npm] : []))
}

export function readEnterpriseNpmSpecifiers(editionsPath: string): readonly string[] {
  return parseEnterpriseNpmSpecifiers(readFileSync(editionsPath, "utf8"))
}

export function parseEnterpriseUiEntries(
  manifestJson: string,
  surface: EnterpriseUiSurface,
): readonly EnterpriseUiEntry[] {
  const manifest = EditionsManifest.parse(JSON.parse(manifestJson))
  return manifest.enterprise.flatMap((entry) =>
    entry[surface] === true && entry.kind === "npm" && entry.npm && entry.path
      ? [{ npm: entry.npm, path: entry.path }]
      : [],
  )
}

export function parseEnterpriseSvelteEntries(manifestJson: string): readonly EnterpriseSvelteEntry[] {
  return parseEnterpriseUiEntries(manifestJson, "svelte")
}

export function readEnterpriseSvelteSpecifiers(editionsPath: string): readonly string[] {
  return parseEnterpriseSvelteEntries(readFileSync(editionsPath, "utf8")).map((entry) => entry.npm)
}

export function isEnterpriseSpecifier(source: string, packages: readonly string[]): boolean {
  return packages.some((pkg) => source === pkg || source.startsWith(`${pkg}/`))
}

export function optionalEnterprisePlugin(input: { packages: readonly string[] }): OptionalEnterprisePlugin {
  const packages = [...input.packages]
  return {
    name: "ellmgate-optional-enterprise",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!isEnterpriseSpecifier(source, packages)) return null
      const resolved = await this.resolve(source, importer, { skipSelf: true })
      if (resolved) return resolved
      return `${UNAVAILABLE_ENTERPRISE_MODULE_PREFIX}${source}`
    },
    load(id) {
      if (!id.startsWith(UNAVAILABLE_ENTERPRISE_MODULE_PREFIX)) return null
      return UNAVAILABLE_ENTERPRISE_MODULE_CODE
    },
  }
}

export function optionalEnterprisePluginFromEditions(editionsPath: string): OptionalEnterprisePlugin {
  return optionalEnterprisePlugin({ packages: readEnterpriseNpmSpecifiers(editionsPath) })
}

export interface EnterpriseTailwindSourcePlugin {
  name: string
  enforce: "pre"
  transform(code: string, id: string): string | null
}

export type EnterpriseSvelteSourcePlugin = EnterpriseTailwindSourcePlugin

export type EnterpriseSvelteSourceOptions = {
  readonly editionsPath: string
  readonly repoRoot: string
  readonly cssFile: string
}

export type EnterpriseTailwindSourceOptions = EnterpriseSvelteSourceOptions & {
  readonly surface: EnterpriseUiSurface
}

function moduleFilePath(id: string): string {
  return path.resolve(id.split("?")[0] ?? id)
}

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right
}

function presentSourceDirectories(options: EnterpriseTailwindSourceOptions): readonly string[] {
  return parseEnterpriseUiEntries(readFileSync(options.editionsPath, "utf8"), options.surface)
    .map((entry) => path.join(options.repoRoot, ...entry.path.split("/"), "src"))
    .filter((dir) => existsSync(dir))
}

function sourceDirective(cssFile: string, dir: string): string {
  const relativeDir = path.relative(path.dirname(cssFile), dir).split(path.sep).join("/")
  return `@source "${relativeDir}";\n`
}

export function enterpriseTailwindSourcePlugin(
  options: EnterpriseTailwindSourceOptions,
): EnterpriseTailwindSourcePlugin {
  return {
    name: `ellmgate-enterprise-${options.surface}-source`,
    enforce: "pre",
    transform(code, id) {
      if (!samePath(moduleFilePath(id), options.cssFile)) return null
      const directories = presentSourceDirectories(options)
      if (directories.length === 0) return null
      return `${code}${directories.map((dir) => sourceDirective(options.cssFile, dir)).join("")}`
    },
  }
}

export function enterpriseSvelteSourcePlugin(options: EnterpriseSvelteSourceOptions): EnterpriseSvelteSourcePlugin {
  return enterpriseTailwindSourcePlugin({ ...options, surface: "svelte" })
}
