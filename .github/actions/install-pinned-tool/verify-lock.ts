import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { listPinnedAssets, resolvePinnedTool, verifyDigest } from "./pinned-tool.ts"

async function verifyOne(lock: unknown, name: string, platform: string, outDir: string): Promise<boolean> {
  try {
    const tool = resolvePinnedTool(lock, name, platform)
    const response = await fetch(tool.asset.url, { redirect: "follow" })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    verifyDigest(bytes, tool.asset.sha256)
    writeFileSync(join(outDir, `${name}-${platform}`), bytes)
    process.stdout.write(`ok ${name} ${tool.version} ${platform}\n`)
    return true
  } catch (error) {
    process.stderr.write(`::error::${name} ${platform}: ${error instanceof Error ? error.message : String(error)}\n`)
    return false
  }
}

async function main(): Promise<void> {
  const lockPath = process.argv[2] ?? "tools.lock.json"
  const outDir = process.argv[3] ?? "pinned-downloads"
  mkdirSync(outDir, { recursive: true })
  const lock: unknown = JSON.parse(readFileSync(lockPath, "utf8"))
  const pairs = listPinnedAssets(lock)
  if (pairs.length === 0) throw new Error("tools.lock.json lists no tool assets")
  const results = await Promise.all(pairs.map(([name, platform]) => verifyOne(lock, name, platform, outDir)))
  if (results.includes(false)) process.exit(1)
}

try {
  await main()
} catch (error) {
  process.stderr.write(`verify-lock: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}
