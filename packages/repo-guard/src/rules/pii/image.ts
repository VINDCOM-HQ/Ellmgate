const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".tif",
  ".tiff",
  ".heic",
  ".avif",
  ".gif",
])

const GPS_IFD_TAG = 0x8825
const ARTIST_TAG = 0x013b

export function isImagePath(extension: string): boolean {
  return IMAGE_EXTENSIONS.has(extension)
}

function readUint16(bytes: Uint8Array, offset: number, little: boolean): number {
  const a = bytes[offset] ?? 0
  const b = bytes[offset + 1] ?? 0
  return little ? a | (b << 8) : (a << 8) | b
}

function readUint32(bytes: Uint8Array, offset: number, little: boolean): number {
  const high = readUint16(bytes, offset + (little ? 2 : 0), little)
  const low = readUint16(bytes, offset + (little ? 0 : 2), little)
  return high * 0x10000 + low
}

export function tiffTags(bytes: Uint8Array, tiffStart: number): number[] {
  const order = String.fromCharCode(bytes[tiffStart] ?? 0, bytes[tiffStart + 1] ?? 0)
  if (order !== "II" && order !== "MM") return []
  const little = order === "II"
  if (readUint16(bytes, tiffStart + 2, little) !== 42) return []
  const ifd = tiffStart + readUint32(bytes, tiffStart + 4, little)
  const count = readUint16(bytes, ifd, little)
  if (ifd + 2 + count * 12 > bytes.length || count > 1000) return []
  return Array.from({ length: count }, (_, index) => readUint16(bytes, ifd + 2 + index * 12, little))
}

function indexOfAscii(bytes: Uint8Array, needle: string, from = 0): number {
  const pattern = new TextEncoder().encode(needle)
  const first = pattern[0]
  for (let index = bytes.indexOf(first ?? 0, from); index !== -1; index = bytes.indexOf(first ?? 0, index + 1)) {
    if (pattern.every((value, offset) => bytes[index + offset] === value)) return index
  }
  return -1
}

function exifStarts(bytes: Uint8Array): number[] {
  const jpeg = indexOfAscii(bytes, "Exif\0\0")
  const png = indexOfAscii(bytes, "eXIf")
  return [jpeg === -1 ? -1 : jpeg + 6, png === -1 ? -1 : png + 4].filter((start) => start > 0)
}

function xmpPacket(bytes: Uint8Array): string | null {
  const start = indexOfAscii(bytes, "<x:xmpmeta")
  if (start === -1) return null
  const end = indexOfAscii(bytes, "</x:xmpmeta>", start)
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(start, end === -1 ? bytes.length : end))
}

const XMP_PERSONAL =
  /<dc:creator\b|exif:GPS(?:Latitude|Longitude)|(?:[A-Za-z]:\\Users\\|\/Users\/|\/home\/)[A-Za-z0-9._-]{2,}/

export function imageMetadataProblems(bytes: Uint8Array): string[] {
  const tags = exifStarts(bytes).flatMap((start) => tiffTags(bytes, start))
  const exif = [
    ...(tags.includes(GPS_IFD_TAG) ? ["EXIF GPS location"] : []),
    ...(tags.includes(ARTIST_TAG) ? ["EXIF artist name"] : []),
  ]
  const xmp = xmpPacket(bytes)
  const xmpProblems = xmp !== null && XMP_PERSONAL.test(xmp) ? ["XMP creator, GPS or user path"] : []
  return [...exif, ...xmpProblems]
}
