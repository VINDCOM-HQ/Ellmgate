import { copyFile, mkdir, readdir, readFile, stat } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { bootLogger } from "./boot-logger.ts"

const ASSET_VERSION_FILE = ".asset-version"

export async function seedBrandingFromDefaults({ appRoot, brandingDir, defaultsDir }) {
  if (process.env.BRANDING_CUSTOM === "1" || process.env.BRANDING_CUSTOM === "true") {
    bootLogger.info("branding: custom mode (BRANDING_CUSTOM), skipping default sync")
    return
  }

  if (!existsSync(defaultsDir)) {
    bootLogger.warn("branding: defaults directory missing, skipping sync")
    return
  }

  const defaultVersion = await readVersion(join(defaultsDir, ASSET_VERSION_FILE))
  const currentVersion = await readVersion(join(brandingDir, ASSET_VERSION_FILE))

  if (defaultVersion && defaultVersion === currentVersion) {
    bootLogger.info("branding: up to date", { version: defaultVersion })
    return
  }

  try {
    await mkdir(brandingDir, { recursive: true })

    const entries = await readdir(defaultsDir)
    let copied = 0
    for (const name of entries) {
      const sourcePath = join(defaultsDir, name)
      const info = await stat(sourcePath)
      if (!info.isFile()) continue
      await copyFile(sourcePath, join(brandingDir, name))
      copied += 1
    }

    bootLogger.info("branding: synced assets from image defaults", {
      copied,
      fromVersion: currentVersion || "none",
      toVersion: defaultVersion || "unknown",
    })
  } catch (err) {
    bootLogger.warn("branding: sync skipped, serving from image defaults via branding-default", { error: err })
  }
}

async function readVersion(path) {
  try {
    return (await readFile(path, "utf8")).trim()
  } catch {
    try {
      return readFileSync(path, "utf8").trim()
    } catch {
      return ""
    }
  }
}

export function resolveBrandingPaths(appRoot) {
  const brandingDir = process.env.BRANDING_DIR || join(appRoot, "branding")
  const defaultsDir = join(appRoot, "branding-default")
  return { brandingDir, defaultsDir }
}
