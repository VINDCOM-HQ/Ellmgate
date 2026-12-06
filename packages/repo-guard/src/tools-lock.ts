import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

export const PLATFORMS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"] as const
export type Platform = (typeof PLATFORMS)[number]

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)

export const PlatformAssetSchema = z
  .object({
    url: z
      .string()
      .url()
      .refine((value) => value.startsWith("https://github.com/"), "assets must come from GitHub releases over https"),
    sha256: Sha256,
    archive: z.enum(["tar.gz", "zip", "none"]),
    member: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !value.includes("..") && !value.startsWith("/"), "member must be a relative path"),
    binarySha256: Sha256.optional(),
  })
  .strict()

export const ToolSchema = z
  .object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    released: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    repository: z.string().url(),
    usedBy: z.array(z.enum(["hooks", "ci", "local"])).min(1),
    platforms: z.partialRecord(z.enum(PLATFORMS), PlatformAssetSchema),
  })
  .strict()

export const ToolsLockSchema = z
  .object({
    schemaVersion: z.literal(1),
    tools: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), ToolSchema),
  })
  .strict()

export type ToolsLock = z.infer<typeof ToolsLockSchema>
export type PlatformAsset = z.infer<typeof PlatformAssetSchema>

export const TOOLS_LOCK_FILE = "tools.lock.json"
export const CACHE_ENV = "ELLMGATE_GUARD_CACHE"

export function parseToolsLock(raw: unknown): ToolsLock {
  const result = ToolsLockSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`${TOOLS_LOCK_FILE} is invalid: ${issues}`)
  }
  return result.data
}

export function loadToolsLock(root: string): ToolsLock {
  return parseToolsLock(JSON.parse(readFileSync(join(root, TOOLS_LOCK_FILE), "utf8")))
}

export function currentPlatform(): Platform | null {
  const key = `${process.platform}-${process.arch}`
  return (PLATFORMS as readonly string[]).includes(key) ? (key as Platform) : null
}

export function defaultCacheRoot(): string {
  const override = process.env[CACHE_ENV]
  if (override && override.length > 0) return override
  return join(homedir(), ".cache", "ellmgate-guard")
}

export function binaryName(asset: PlatformAsset): string {
  return asset.member.slice(asset.member.lastIndexOf("/") + 1)
}

export function toolDirectory(cacheRoot: string, tool: string, version: string, platform: Platform): string {
  return join(cacheRoot, tool, version, platform)
}

export function toolBinaryPath(lock: ToolsLock, tool: string, platform: Platform, cacheRoot: string): string {
  const entry = lock.tools[tool]
  const asset = entry?.platforms[platform]
  if (!entry || !asset) throw new Error(`${TOOLS_LOCK_FILE} has no ${tool} build for ${platform}`)
  return join(toolDirectory(cacheRoot, tool, entry.version, platform), binaryName(asset))
}
