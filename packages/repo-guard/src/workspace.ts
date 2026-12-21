import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join, normalize } from "node:path"
import { z } from "zod"
import { groupAllowlists, loadAllowlistDir, type AllowEntry, type Allowlists } from "./allowlist"
import { loadBaselineDir, mergeBaselines, type BaselineFile, type Baselines } from "./baseline"
import { loadConfig, type GuardConfig } from "./config"
import type { AllowlistSource } from "./commit-allowlist"
import type { Scope } from "./engine"
import { configValue } from "./git"
import type { PrivateDenylist } from "./rules/rule"

export const PUBLIC_ALLOWLIST_DIR = "packages/repo-guard/allowlist"
export const PUBLIC_BASELINE_DIR = "packages/repo-guard/baseline"
export const PRIVATE_CONFIG_ENV = "GUARD_PRIVATE_CONFIG"
export const PRIVATE_CONFIG_GIT_KEY = "guard.privateConfig"

const RelativePath = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => !isAbsolute(value) && !normalize(value).startsWith(".."), "must stay inside the repository")

export const PrivateOverlaySchema = z
  .object({
    version: z.literal(1),
    scope: z.enum(["community", "all"]),
    denylist: RelativePath.optional(),
    denylistSkip: RelativePath.optional(),
    denylistReviewedLines: RelativePath.optional(),
    allowlistDir: RelativePath.optional(),
    baselineDir: RelativePath.optional(),
  })
  .strict()

export type PrivateOverlay = z.infer<typeof PrivateOverlaySchema> & { readonly source: string }

export type Workspace = {
  readonly root: string
  readonly config: GuardConfig
  readonly overlay: PrivateOverlay | null
  readonly scope: Scope
  readonly allowEntries: readonly AllowEntry[]
  readonly allowlists: Allowlists
  readonly publicBaselines: readonly BaselineFile[]
  readonly privateBaselines: readonly BaselineFile[]
  readonly baselines: Baselines
  readonly denylist: PrivateDenylist | null
}

function overlayPath(root: string): string | null {
  const fromEnv = process.env[PRIVATE_CONFIG_ENV]
  if (fromEnv && fromEnv.length > 0) return fromEnv
  return configValue(root, PRIVATE_CONFIG_GIT_KEY)
}

export function loadOverlay(root: string): PrivateOverlay | null {
  const relative = overlayPath(root)
  if (relative === null) return null
  const path = isAbsolute(relative) ? relative : join(root, relative)
  if (!existsSync(path)) throw new Error(`the private guard overlay ${relative} does not exist`)
  const result = PrivateOverlaySchema.safeParse(JSON.parse(readFileSync(path, "utf8")))
  if (!result.success) throw new Error(`the private guard overlay ${relative} is invalid`)
  return { ...result.data, source: relative }
}

function readPatternLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

function loadDenylist(root: string, overlay: PrivateOverlay): PrivateDenylist | null {
  if (!overlay.denylist) return null
  const patterns = readPatternLines(join(root, overlay.denylist)).map((source) => new RegExp(source, "i"))
  const skipPrefixes = overlay.denylistSkip ? readPatternLines(join(root, overlay.denylistSkip)) : []
  const reviewedLines = new Set(
    overlay.denylistReviewedLines ? readPatternLines(join(root, overlay.denylistReviewedLines)) : [],
  )
  return { patterns, skipPrefixes, reviewedLines }
}

export function allowlistSources(workspace: Workspace): AllowlistSource[] {
  const publicSource = { dir: PUBLIC_ALLOWLIST_DIR, label: PUBLIC_ALLOWLIST_DIR }
  const privateDir = workspace.overlay?.allowlistDir
  return privateDir ? [publicSource, { dir: privateDir, label: "private" }] : [publicSource]
}

export function withAllowEntries(workspace: Workspace, allowEntries: readonly AllowEntry[]): Workspace {
  return { ...workspace, allowEntries, allowlists: groupAllowlists(allowEntries) }
}

export function loadWorkspace(root: string, options: { readonly withOverlay?: boolean } = {}): Workspace {
  const config = loadConfig(root)
  const overlay = options.withOverlay === false ? null : loadOverlay(root)
  const privateAllow = overlay?.allowlistDir ? loadAllowlistDir(join(root, overlay.allowlistDir), "private") : []
  const allowEntries = [...loadAllowlistDir(join(root, PUBLIC_ALLOWLIST_DIR), PUBLIC_ALLOWLIST_DIR), ...privateAllow]
  const publicBaselines = loadBaselineDir(join(root, PUBLIC_BASELINE_DIR), PUBLIC_BASELINE_DIR)
  const privateBaselines = overlay?.baselineDir ? loadBaselineDir(join(root, overlay.baselineDir), "private") : []
  return {
    root,
    config,
    overlay,
    scope: overlay?.scope ?? "community",
    allowEntries,
    allowlists: groupAllowlists(allowEntries),
    publicBaselines,
    privateBaselines,
    baselines: mergeBaselines([...publicBaselines, ...privateBaselines]),
    denylist: overlay ? loadDenylist(root, overlay) : null,
  }
}
