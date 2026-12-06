import { readFile } from "node:fs/promises"
import { join } from "node:path"

const ASSET_VERSION_FILE = ".asset-version"

export function primaryBrandingDir(): string {
  return process.env.BRANDING_DIR || "./branding"
}

export function defaultBrandingDir(): string {
  return join(process.cwd(), "branding-default")
}

async function readAssetVersion(dir: string): Promise<string> {
  try {
    return (await readFile(join(dir, ASSET_VERSION_FILE), "utf8")).trim()
  } catch {
    return ""
  }
}

export async function brandingSearchDirs(): Promise<string[]> {
  const primary = primaryBrandingDir()
  const defaults = defaultBrandingDir()

  if (process.env.BRANDING_CUSTOM === "1" || process.env.BRANDING_CUSTOM === "true") {
    return [primary, defaults]
  }

  const [primaryVersion, defaultVersion] = await Promise.all([readAssetVersion(primary), readAssetVersion(defaults)])

  if (defaultVersion && defaultVersion !== primaryVersion) {
    return [defaults, primary]
  }

  return [primary, defaults]
}

export async function readBrandingAsset(filename: string): Promise<Buffer | null> {
  for (const dir of await brandingSearchDirs()) {
    try {
      return await readFile(join(dir, filename))
    } catch {}
  }
  return null
}
