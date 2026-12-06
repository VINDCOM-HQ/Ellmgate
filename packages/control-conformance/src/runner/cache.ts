import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

export const CACHE_FORMAT = 1
export const LIVE_CACHE_DAYS = 7

const Entry = z.strictObject({
  key: z.string(),
  passedAt: z.string().datetime(),
  lane: z.enum(["deterministic", "live"]),
})
type Entry = z.infer<typeof Entry>

export type CacheInput = {
  readonly caseId: string
  readonly caseJson: string
  readonly cell: string
  readonly lane: "deterministic" | "live"
  readonly blobs: readonly string[]
  readonly extra: readonly string[]
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function cacheKey(input: CacheInput): string {
  const hash = createHash("sha256")
  hash.update(`format:${CACHE_FORMAT}\n`)
  hash.update(`case:${input.caseId}\n${input.caseJson}\n`)
  hash.update(`cell:${input.cell}\nlane:${input.lane}\n`)
  for (const blob of [...input.blobs].sort()) hash.update(`blob:${blob}\n`)
  for (const item of input.extra) hash.update(`extra:${item}\n`)
  return hash.digest("hex")
}

export class ResultCache {
  constructor(private readonly dir: string) {}

  private file(key: string): string {
    return join(this.dir, `${key}.json`)
  }

  hasPass(key: string, now: Date): boolean {
    const path = this.file(key)
    if (!existsSync(path)) return false
    const parsed = Entry.safeParse(parseJson(readFileSync(path, "utf8")))
    if (!parsed.success || parsed.data.key !== key) return false
    if (parsed.data.lane === "deterministic") return true
    const ageMs = now.getTime() - Date.parse(parsed.data.passedAt)
    return ageMs >= 0 && ageMs < LIVE_CACHE_DAYS * 24 * 60 * 60 * 1000
  }

  recordPass(key: string, lane: Entry["lane"], now: Date): void {
    mkdirSync(this.dir, { recursive: true })
    const entry: Entry = { key, passedAt: now.toISOString(), lane }
    writeFileSync(this.file(key), JSON.stringify(entry))
  }
}
