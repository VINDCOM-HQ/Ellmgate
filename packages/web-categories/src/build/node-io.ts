import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { join, resolve, sep } from "node:path"
import { sha256Hex } from "../hash"
import type { FetchBytes, PackageFiles } from "./build"
import { IntegrityError } from "./build"

const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
const ALLOWED_DOWNLOAD_PREFIX = "https://raw.githubusercontent.com/"

function inside(root: string, path: string): string {
  const absolute = resolve(root, path)
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error(`Path escapes the package: ${path}`)
  return absolute
}

export function createPackageFiles(rootInput: string): PackageFiles {
  const root = resolve(rootInput)
  return {
    readText: async (path) => readFile(inside(root, path), "utf8"),
    readBytes: async (path) => new Uint8Array(await readFile(inside(root, path))),
    exists: async (path) => {
      try {
        await stat(inside(root, path))
        return true
      } catch {
        return false
      }
    },
  }
}

export async function downloadBytes(url: string): Promise<Uint8Array> {
  if (!url.startsWith(ALLOWED_DOWNLOAD_PREFIX)) throw new Error(`Refusing to download from ${url}`)
  const response = await fetch(url, { redirect: "error" })
  if (!response.ok) throw new Error(`Download failed (${response.status}) for ${url}`)
  const declared = Number(response.headers.get("content-length") ?? "0")
  if (declared > MAX_DOWNLOAD_BYTES) throw new Error(`Download too large for ${url}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new Error(`Download too large for ${url}`)
  return bytes
}

export function createCachedFetcher(
  cacheDirInput: string,
  download: (url: string) => Promise<Uint8Array> = downloadBytes,
): FetchBytes {
  const cacheDir = resolve(cacheDirInput)
  return async (url, expectedSha256) => {
    const cachePath = join(cacheDir, expectedSha256)
    try {
      const cached = new Uint8Array(await readFile(cachePath))
      if (sha256Hex(cached) === expectedSha256) return cached
    } catch {
      await mkdir(cacheDir, { recursive: true })
    }
    const bytes = await download(url)
    const actual = sha256Hex(bytes)
    if (actual !== expectedSha256) {
      throw new IntegrityError(`sha256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`)
    }
    await mkdir(cacheDir, { recursive: true })
    await writeFile(cachePath, bytes)
    return bytes
  }
}
