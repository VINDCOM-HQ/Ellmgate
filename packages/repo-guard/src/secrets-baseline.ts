import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { createWorkDir, removeWorkDir } from "./work-dir"
import { blobSizes, readBlobs, MAX_CONTENT_BYTES, type TreeEntry } from "./blobs"
import { runSecretScan, type ScannerBinary, type SecretHit } from "./secrets"

export const SECRETS_BASELINE_FILE = "secrets.json"

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)

export const SecretFingerprintSchema = z
  .object({ rule: z.string().min(1).max(100), file: z.string().min(1).max(400), sha256: Sha256 })
  .strict()

export const SecretsBaselineSchema = z
  .object({
    rule: z.literal("secrets"),
    reason: z.string().trim().min(15).max(500),
    entries: z.array(SecretFingerprintSchema).max(20000),
  })
  .strict()

export type SecretFingerprint = z.infer<typeof SecretFingerprintSchema>

export const SECRETS_BASELINE_REASON =
  "Synthetic test credentials present when the hashed secrets baseline was introduced; keyed by rule, file and SHA-256 of the value so a real secret never matches."

export function fingerprintKey(entry: SecretFingerprint): string {
  return `${entry.rule}\u0000${entry.file}\u0000${entry.sha256}`
}

export function loadSecretsBaseline(dir: string): SecretFingerprint[] {
  const path = join(dir, SECRETS_BASELINE_FILE)
  if (!existsSync(path)) return []
  const result = SecretsBaselineSchema.safeParse(JSON.parse(readFileSync(path, "utf8")))
  if (!result.success) throw new Error(`${SECRETS_BASELINE_FILE} in ${dir} is invalid`)
  return result.data.entries
}

export function writeSecretsBaseline(dir: string, entries: readonly SecretFingerprint[]): void {
  mkdirSync(dir, { recursive: true })
  const unique = [...new Map(entries.map((entry) => [fingerprintKey(entry), entry])).values()].sort(
    (left, right) =>
      left.file.localeCompare(right.file) ||
      left.rule.localeCompare(right.rule) ||
      left.sha256.localeCompare(right.sha256),
  )
  const body = { rule: "secrets", reason: SECRETS_BASELINE_REASON, entries: unique }
  writeFileSync(join(dir, SECRETS_BASELINE_FILE), `${JSON.stringify(body, null, 2)}\n`)
}

function materialise(
  repoRoot: string,
  all: readonly TreeEntry[],
  keep: (path: string) => boolean,
  into: string,
): number {
  const entries = all.filter((entry) => keep(entry.path))
  const sizes = blobSizes(
    repoRoot,
    entries.map((entry) => entry.sha),
  )
  const readable = entries.filter((entry) => (sizes.get(entry.sha) ?? 0) <= MAX_CONTENT_BYTES)
  const blobs = readBlobs(
    repoRoot,
    readable.map((entry) => entry.sha),
  )
  for (const entry of readable) {
    const target = join(into, entry.path)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, blobs.get(entry.sha) ?? new Uint8Array())
  }
  return readable.length
}

export type TreeScanOptions = {
  readonly repoRoot: string
  readonly entries: readonly TreeEntry[]
  readonly configPath: string
  readonly keep: (path: string) => boolean
}

export function scanTreeHits(binary: ScannerBinary, options: TreeScanOptions): SecretHit[] {
  const scratch = createWorkDir("repo-guard-secrets")
  try {
    const tree = join(scratch.path, "tree")
    mkdirSync(tree, { recursive: true })
    materialise(options.repoRoot, options.entries, options.keep, tree)
    return [...runSecretScan(binary, { kind: "dir", path: tree }, options).hits]
  } finally {
    removeWorkDir(scratch)
  }
}

export function toFingerprint(hit: SecretFingerprint): SecretFingerprint {
  return { rule: hit.rule, file: hit.file, sha256: hit.sha256 }
}

export function scanTreeFingerprints(binary: ScannerBinary, options: TreeScanOptions): SecretFingerprint[] {
  return scanTreeHits(binary, options).map(toFingerprint)
}

export function newFingerprints<T extends SecretFingerprint>(
  observed: readonly T[],
  baseline: readonly SecretFingerprint[],
): T[] {
  const known = new Set(baseline.map(fingerprintKey))
  return observed.filter((entry) => !known.has(fingerprintKey(entry)))
}
