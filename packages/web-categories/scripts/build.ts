import { readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { buildCategoryPack, type BuildResult } from "../src/build/build"
import { createCachedFetcher, createPackageFiles } from "../src/build/node-io"

const PACKAGE_ROOT = resolve(import.meta.dir, "..")
const PACK_PATH = join(PACKAGE_ROOT, "pack", "categories.pack")
const MANIFEST_PATH = join(PACKAGE_ROOT, "pack", "manifest.json")

interface Flags {
  readonly allowChurn: boolean
  readonly check: boolean
  readonly report: string | null
}

function parseFlags(argv: readonly string[]): Flags {
  const known = new Set(["--allow-churn", "--check", "--report"])
  argv.forEach((arg, index) => {
    if (arg.startsWith("--") && !known.has(arg)) throw new Error(`Unknown flag ${arg}`)
    if (!arg.startsWith("--") && argv[index - 1] !== "--report") throw new Error(`Unexpected argument ${arg}`)
  })
  const reportIndex = argv.indexOf("--report")
  const report = reportIndex >= 0 ? (argv[reportIndex + 1] ?? null) : null
  if (reportIndex >= 0 && report === null) throw new Error("--report needs a file path")
  return { allowChurn: argv.includes("--allow-churn"), check: argv.includes("--check"), report }
}

function summary(result: BuildResult): string {
  const categories = result.manifest.categories.map((category) => `  ${category.id}: ${category.count}`).join("\n")
  const sources = result.sources
    .map(
      (source) =>
        `  ${source.id}: accepted ${source.stats.accepted}, invalid ${source.stats.invalid}, public suffix ${source.stats.publicSuffix}, private parent ${source.stats.privateSectionParent}`,
    )
    .join("\n")
  const churn = result.churn
    .map((report) => `  ${report.id}: ${report.previous} -> ${report.next} (${(report.churn * 100).toFixed(1)}%)`)
    .join("\n")
  return [
    `pack ${result.manifest.version} sha256 ${result.manifest.sha256}`,
    `entries ${result.manifest.entryCount} (${result.pack.byteLength} bytes)`,
    "categories:",
    categories,
    "sources:",
    sources,
    `merge: ${JSON.stringify(result.merge)}`,
    ...(churn ? ["churn:", churn] : []),
    "",
  ].join("\n")
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const result = await buildCategoryPack({
    files: createPackageFiles(PACKAGE_ROOT),
    fetchBytes: createCachedFetcher(join(PACKAGE_ROOT, ".cache", "sources")),
    allowChurn: flags.allowChurn || flags.check,
  })
  process.stdout.write(summary(result))
  if (flags.report) {
    await writeFile(
      flags.report,
      `${JSON.stringify({ manifest: result.manifest, churn: result.churn, sources: result.sources, merge: result.merge, failures: result.failures }, null, 2)}\n`,
    )
  }
  if (result.failures.length > 0) {
    process.stderr.write(
      `Build gates failed:\n${result.failures.map((failure) => `  [${failure.gate}] ${failure.message}`).join("\n")}\n`,
    )
    return 1
  }
  if (flags.check) {
    const committedPack = new Uint8Array(await readFile(PACK_PATH))
    const committedManifest = await readFile(MANIFEST_PATH, "utf8")
    const same =
      Buffer.compare(Buffer.from(committedPack), Buffer.from(result.pack)) === 0 &&
      committedManifest === result.manifestText
    if (!same) {
      process.stderr.write("The committed pack does not match a rebuild from the pinned sources.\n")
      return 1
    }
    process.stdout.write("The committed pack matches a rebuild from the pinned sources.\n")
    return 0
  }
  await writeFile(PACK_PATH, result.pack)
  await writeFile(MANIFEST_PATH, result.manifestText)
  process.stdout.write(`wrote ${PACK_PATH} and ${MANIFEST_PATH}\n`)
  return 0
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  },
)
