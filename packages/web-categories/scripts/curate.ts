import { readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { normaliseCategoryId, type CategoryId } from "../src/categories"
import { CURATED_PLAINTEXT } from "../src/build/build"
import { EXACT_KEYWORD, hashedFileName } from "../src/build/curated"
import { domainHashHex } from "../src/hash"
import { normaliseEntryDomain } from "../src/host"
import { parsePublicSuffixList } from "../src/psl"
import { parseListLines, parseSafetyNet } from "../src/safety-net"

const PACKAGE_ROOT = resolve(import.meta.dir, "..")
const USAGE =
  "usage: bun run categories:add <category> <domain> [--exact] | bun run categories:remove <category> <domain>"

async function readOptional(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8")
  } catch {
    return ""
  }
}

function keyOf(line: string): string {
  return line.split(/\s+/)[0] ?? ""
}

async function rewrite(path: string, lines: readonly string[]): Promise<void> {
  const unique = [...new Map(lines.map((line) => [keyOf(line), line])).values()].sort()
  if (unique.length === 0) {
    await rm(path, { force: true })
    return
  }
  await writeFile(path, `${unique.join("\n")}\n`)
}

async function validatedDomain(raw: string): Promise<string> {
  const domain = normaliseEntryDomain(raw)
  if (domain === null) throw new Error("Not a valid domain")
  const psl = parsePublicSuffixList(await readFile(join(PACKAGE_ROOT, "data", "public_suffix_list.dat"), "utf8"))
  if (psl.isPublicSuffix(domain)) throw new Error("That is a public suffix; use a TLD rule instead")
  if (psl.isPrivateSectionParent(domain))
    throw new Error("That domain hosts other people's sites (PSL private section); it cannot be categorised")
  const safetyNet = parseSafetyNet(await readFile(join(PACKAGE_ROOT, "safety-net.txt"), "utf8"))
  if (safetyNet.covers(domain)) throw new Error("That domain is equal to or under a safety net domain")
  return domain
}

async function curatePlaintext(
  file: string,
  action: "add" | "remove",
  domain: string,
  exact: boolean,
): Promise<string> {
  const path = join(PACKAGE_ROOT, file)
  const lines = parseListLines(await readOptional(path))
  const others = lines.filter((line) => keyOf(line) !== domain)
  const next = action === "add" ? [...others, exact ? `${domain} ${EXACT_KEYWORD}` : domain] : others
  await rewrite(path, next)
  return `${action === "add" ? "added" : "removed"} ${domain} in ${file}`
}

async function curateHashed(
  category: CategoryId,
  action: "add" | "remove",
  domain: string,
  exact: boolean,
): Promise<string> {
  const hash = domainHashHex(domain)
  const addPath = join(PACKAGE_ROOT, "curated", "hashed", hashedFileName(category, "add"))
  const removePath = join(PACKAGE_ROOT, "curated", "hashed", hashedFileName(category, "remove"))
  const adds = parseListLines(await readOptional(addPath))
  const removes = parseListLines(await readOptional(removePath))
  const addsWithout = adds.filter((line) => keyOf(line) !== hash)
  const removesWithout = removes.filter((line) => keyOf(line) !== hash)
  if (action === "add") {
    await rewrite(addPath, [...addsWithout, exact ? `${hash} ${EXACT_KEYWORD}` : hash])
    await rewrite(removePath, removesWithout)
    return `added ${hash} to ${category}`
  }
  const wasCurated = addsWithout.length !== adds.length
  await rewrite(addPath, addsWithout)
  await rewrite(removePath, wasCurated ? removesWithout : [...removesWithout, hash])
  return wasCurated ? `removed curated entry ${hash} from ${category}` : `recorded removal ${hash} for ${category}`
}

async function main(): Promise<void> {
  const [action, rawCategory, rawDomain, ...rest] = process.argv.slice(2)
  if ((action !== "add" && action !== "remove") || !rawCategory || !rawDomain) throw new Error(USAGE)
  const exact = rest.includes("--exact")
  if (rest.some((arg) => arg !== "--exact") || (exact && action === "remove")) throw new Error(USAGE)
  const category = normaliseCategoryId(rawCategory)
  if (category === null) throw new Error(`Unknown category ${rawCategory}`)
  const domain = action === "add" ? await validatedDomain(rawDomain) : normaliseEntryDomain(rawDomain)
  if (domain === null) throw new Error("Not a valid domain")
  const plaintext = CURATED_PLAINTEXT.find((entry) => entry.category === category)
  const message = plaintext
    ? await curatePlaintext(plaintext.file, action, domain, exact)
    : await curateHashed(category, action, domain, exact)
  process.stdout.write(`${message}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
