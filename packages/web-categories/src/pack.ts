import { domainHash, sha256Hex } from "./hash"
import { isValidAsciiHostname, lenientLookupHost, lookupSuffixes, normaliseEntryDomain } from "./host"
import { EMPTY_SAFETY_NET, type SafetyNet } from "./safety-net"
import { THREAT_FEED_CATEGORY } from "./categories"
import type { CategoryPack, HostCategorisation, PackEntry } from "./pack-types"

export type { CategoryPack, HostCategorisation, PackEntry } from "./pack-types"

export const PACK_MAGIC = "EGCP"
export const PACK_FORMAT_VERSION = 1
export const PACK_ENTRY_SIZE = 13
export const PACK_MAX_CATEGORIES = 32
export const PACK_FLAG_EXACT = 1
export const PACK_MAX_BYTES = 64 * 1024 * 1024

const CATEGORY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
const HEADER_SIZE = 10
const U64_MAX = (1n << 64n) - 1n

export class PackFormatError extends Error {
  constructor(message: string) {
    super(`Invalid category pack: ${message}`)
    this.name = "PackFormatError"
  }
}

function validateCategoryIds(categoryIds: readonly string[]): void {
  if (categoryIds.length === 0 || categoryIds.length > PACK_MAX_CATEGORIES) {
    throw new PackFormatError(`category count must be 1..${PACK_MAX_CATEGORIES}`)
  }
  if (new Set(categoryIds).size !== categoryIds.length) throw new PackFormatError("duplicate category id")
  for (const id of categoryIds) {
    if (!CATEGORY_ID_PATTERN.test(id)) throw new PackFormatError(`invalid category id ${JSON.stringify(id)}`)
  }
}

function allowedMask(categoryCount: number): number {
  return categoryCount === 32 ? 0xffffffff : (1 << categoryCount) - 1
}

export function encodePack(categoryIds: readonly string[], entries: readonly PackEntry[]): Uint8Array<ArrayBuffer> {
  validateCategoryIds(categoryIds)
  const sorted = [...entries].sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
  const mask = allowedMask(categoryIds.length)
  sorted.forEach((entry, index) => {
    if (entry.hash < 0n || entry.hash > U64_MAX) throw new PackFormatError("hash out of range")
    if (entry.categories === 0 || ((entry.categories >>> 0) & ~mask) !== 0) {
      throw new PackFormatError("entry category mask is empty or names an unknown category")
    }
    const previous = sorted[index - 1]
    if (previous && previous.hash === entry.hash) throw new PackFormatError("duplicate entry hash")
  })
  const idBytes = categoryIds.map((id) => new TextEncoder().encode(id))
  const categoryBytes = idBytes.reduce((total, bytes) => total + 1 + bytes.length, 0)
  const size = HEADER_SIZE + categoryBytes + 4 + sorted.length * PACK_ENTRY_SIZE
  const buffer = new ArrayBuffer(size)
  const view = new DataView(buffer)
  const out = new Uint8Array(buffer)
  out.set(new TextEncoder().encode(PACK_MAGIC), 0)
  view.setUint16(4, PACK_FORMAT_VERSION, true)
  view.setUint16(6, 0, true)
  view.setUint16(8, categoryIds.length, true)
  const afterCategories = idBytes.reduce((offset, bytes) => {
    view.setUint8(offset, bytes.length)
    out.set(bytes, offset + 1)
    return offset + 1 + bytes.length
  }, HEADER_SIZE)
  view.setUint32(afterCategories, sorted.length, true)
  sorted.forEach((entry, index) => {
    const offset = afterCategories + 4 + index * PACK_ENTRY_SIZE
    view.setBigUint64(offset, entry.hash, true)
    view.setUint32(offset + 8, entry.categories >>> 0, true)
    view.setUint8(offset + 12, entry.exact ? PACK_FLAG_EXACT : 0)
  })
  return out
}

export function decodePack(input: Uint8Array): CategoryPack {
  if (input.byteLength > PACK_MAX_BYTES) throw new PackFormatError("pack is too large")
  const bytes = new Uint8Array(input)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < HEADER_SIZE + 4) throw new PackFormatError("truncated header")
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== PACK_MAGIC) throw new PackFormatError("bad magic")
  if (view.getUint16(4, true) !== PACK_FORMAT_VERSION) throw new PackFormatError("unsupported version")
  if (view.getUint16(6, true) !== 0) throw new PackFormatError("reserved field is not zero")
  const categoryCount = view.getUint16(8, true)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const categoryIds: string[] = []
  let offset = HEADER_SIZE
  for (let index = 0; index < categoryCount; index += 1) {
    if (offset + 1 > bytes.byteLength) throw new PackFormatError("truncated category table")
    const length = view.getUint8(offset)
    if (offset + 1 + length > bytes.byteLength) throw new PackFormatError("truncated category id")
    categoryIds.push(decodeCategoryId(decoder, bytes.subarray(offset + 1, offset + 1 + length)))
    offset += 1 + length
  }
  validateCategoryIds(categoryIds)
  if (offset + 4 > bytes.byteLength) throw new PackFormatError("truncated entry count")
  const entryCount = view.getUint32(offset, true)
  const entriesStart = offset + 4
  if (bytes.byteLength - entriesStart !== entryCount * PACK_ENTRY_SIZE) {
    throw new PackFormatError("entry table length does not match the entry count")
  }
  const mask = allowedMask(categoryCount)
  const hashAt = (index: number): bigint => view.getBigUint64(entriesStart + index * PACK_ENTRY_SIZE, true)
  const categoriesAt = (index: number): number => view.getUint32(entriesStart + index * PACK_ENTRY_SIZE + 8, true)
  const flagsAt = (index: number): number => view.getUint8(entriesStart + index * PACK_ENTRY_SIZE + 12)
  for (let index = 0; index < entryCount; index += 1) {
    if (index > 0 && hashAt(index - 1) >= hashAt(index)) throw new PackFormatError("entries are not sorted and unique")
    const categories = categoriesAt(index)
    if (categories === 0 || (categories & ~mask) !== 0) throw new PackFormatError("entry category mask is invalid")
    if ((flagsAt(index) & ~PACK_FLAG_EXACT) !== 0) throw new PackFormatError("entry has unknown flags")
  }
  const findIndex = (hash: bigint): number => {
    let low = 0
    let high = entryCount - 1
    while (low <= high) {
      const middle = (low + high) >>> 1
      const value = hashAt(middle)
      if (value === hash) return middle
      if (value < hash) low = middle + 1
      else high = middle - 1
    }
    return -1
  }
  const frozenIds = Object.freeze([...categoryIds])
  const categoriesOf = (value: number): string[] => frozenIds.filter((_, index) => (value >>> index) & 1)
  const lookupMaskWhere = (host: string, include: (suffix: string) => boolean): number => {
    const normalised = lenientLookupHost(host)
    if (normalised === null) return 0
    return lookupSuffixes(normalised).reduce((result, suffix) => {
      if (!include(suffix)) return result
      const index = findIndex(domainHash(suffix))
      if (index < 0) return result
      const exact = (flagsAt(index) & PACK_FLAG_EXACT) !== 0
      if (exact && suffix !== normalised) return result
      return (result | categoriesAt(index)) >>> 0
    }, 0)
  }
  const lookupMask = (host: string): number => lookupMaskWhere(host, () => true)
  return Object.freeze({
    categoryIds: frozenIds,
    entryCount,
    lookupMask,
    lookupMaskWhere,
    lookup: (host: string) => categoriesOf(lookupMask(host)),
    categoriesOf,
    maskOf: (ids: readonly string[]) =>
      ids.reduce((result, id) => {
        const index = frozenIds.indexOf(id)
        return index < 0 ? result : (result | (1 << index)) >>> 0
      }, 0),
    entries: function* (): Generator<PackEntry> {
      for (let index = 0; index < entryCount; index += 1) {
        yield {
          hash: hashAt(index),
          categories: categoriesAt(index),
          exact: (flagsAt(index) & PACK_FLAG_EXACT) !== 0,
        }
      }
    },
  })
}

function decodeCategoryId(decoder: TextDecoder, bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes)
  } catch {
    throw new PackFormatError("category id is not UTF-8")
  }
}

export function categoriseHost(
  pack: CategoryPack,
  host: string,
  safetyNet: SafetyNet = EMPTY_SAFETY_NET,
): HostCategorisation {
  const normalised = lenientLookupHost(host)
  if (normalised === null) return { host: null, categories: [], safetyNet: false }
  if (safetyNet.covers(normalised)) return { host: normalised, categories: [], safetyNet: true }
  return { host: normalised, categories: pack.lookup(normalised), safetyNet: false }
}

export function packSha256(bytes: Uint8Array): string {
  return sha256Hex(bytes)
}

export interface ThreatFeedDomain {
  readonly domain: string
  readonly exact?: boolean
}

export interface ThreatFeedPack {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly sha256: string
  readonly entryCount: number
  readonly rejected: readonly string[]
  readonly safetyNetSkipped: number
}

export function buildThreatFeedPack(
  domains: readonly (string | ThreatFeedDomain)[],
  safetyNet: SafetyNet = EMPTY_SAFETY_NET,
): ThreatFeedPack {
  const merged = new Map<bigint, boolean>()
  const rejected: string[] = []
  let safetyNetSkipped = 0
  for (const item of domains) {
    const raw = typeof item === "string" ? item : item.domain
    const exact = typeof item === "string" ? false : item.exact === true
    const domain = normaliseEntryDomain(raw)
    if (domain === null || !isValidAsciiHostname(domain)) {
      rejected.push(raw)
      continue
    }
    if (safetyNet.domains.has(domain)) {
      safetyNetSkipped += 1
      continue
    }
    const hash = domainHash(domain)
    const existing = merged.get(hash)
    merged.set(hash, existing === undefined ? exact : existing && exact)
  }
  const entries = [...merged].map(([hash, exact]) => ({ hash, categories: 1, exact }))
  const bytes = encodePack([THREAT_FEED_CATEGORY], entries)
  return { bytes, sha256: packSha256(bytes), entryCount: entries.length, rejected, safetyNetSkipped }
}

export function mergeThreatFeedPacks(
  packs: readonly CategoryPack[],
): Omit<ThreatFeedPack, "rejected" | "safetyNetSkipped"> {
  const merged = new Map<bigint, boolean>()
  for (const pack of packs) {
    for (const entry of pack.entries()) {
      const existing = merged.get(entry.hash)
      merged.set(entry.hash, existing === undefined ? entry.exact : existing && entry.exact)
    }
  }
  const entries = [...merged].map(([hash, exact]) => ({ hash, categories: 1, exact }))
  const bytes = encodePack([THREAT_FEED_CATEGORY], entries)
  return { bytes, sha256: packSha256(bytes), entryCount: entries.length }
}
