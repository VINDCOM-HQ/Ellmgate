export type RgbImage = {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
}

export type BmpHeader = {
  readonly width: number
  readonly height: number
  readonly bitsPerPixel: number
  readonly compression: number
  readonly coloursUsed: number
  readonly pixelOffset: number
}

const FILE_HEADER_BYTES = 14
const INFO_HEADER_BYTES = 40
const PALETTE_ENTRY_BYTES = 4
const MAX_COLOURS = 256
const PIXELS_PER_METRE_96_DPI = 3780

type Indexed = {
  readonly palette: readonly number[]
  readonly indices: Uint8Array
}

function rgbAt(image: RgbImage, pixel: number): number {
  const offset = pixel * 3
  return ((image.data[offset] ?? 0) << 16) | ((image.data[offset + 1] ?? 0) << 8) | (image.data[offset + 2] ?? 0)
}

export function indexColours(image: RgbImage): Indexed {
  const count = image.width * image.height
  if (image.data.length !== count * 3) throw new Error("image data must be 8-bit RGB")
  const colours = Array.from({ length: count }, (_, pixel) => rgbAt(image, pixel))
  const palette = [...new Set(colours)].sort((a, b) => a - b)
  if (palette.length > MAX_COLOURS) throw new Error(`image has ${palette.length} colours; an 8-bit BMP holds 256`)
  const lookup = new Map(palette.map((colour, index) => [colour, index]))
  return { palette, indices: Uint8Array.from(colours, (colour) => lookup.get(colour) ?? 0) }
}

function rowStride(width: number): number {
  return Math.ceil(width / 4) * 4
}

export function encodeBmp8(image: RgbImage): Buffer {
  const { palette, indices } = indexColours(image)
  const stride = rowStride(image.width)
  const pixelOffset = FILE_HEADER_BYTES + INFO_HEADER_BYTES + palette.length * PALETTE_ENTRY_BYTES
  const pixelBytes = stride * image.height
  const bytes = Buffer.alloc(pixelOffset + pixelBytes)
  bytes.write("BM", 0, "ascii")
  bytes.writeUInt32LE(bytes.length, 2)
  bytes.writeUInt32LE(pixelOffset, 10)
  bytes.writeUInt32LE(INFO_HEADER_BYTES, 14)
  bytes.writeInt32LE(image.width, 18)
  bytes.writeInt32LE(image.height, 22)
  bytes.writeUInt16LE(1, 26)
  bytes.writeUInt16LE(8, 28)
  bytes.writeUInt32LE(0, 30)
  bytes.writeUInt32LE(pixelBytes, 34)
  bytes.writeInt32LE(PIXELS_PER_METRE_96_DPI, 38)
  bytes.writeInt32LE(PIXELS_PER_METRE_96_DPI, 42)
  bytes.writeUInt32LE(palette.length, 46)
  bytes.writeUInt32LE(palette.length, 50)
  palette.forEach((colour, index) => {
    const entry = FILE_HEADER_BYTES + INFO_HEADER_BYTES + index * PALETTE_ENTRY_BYTES
    bytes.writeUInt8(colour & 0xff, entry)
    bytes.writeUInt8((colour >> 8) & 0xff, entry + 1)
    bytes.writeUInt8((colour >> 16) & 0xff, entry + 2)
  })
  for (let row = 0; row < image.height; row += 1) {
    const source = (image.height - 1 - row) * image.width
    bytes.set(indices.subarray(source, source + image.width), pixelOffset + row * stride)
  }
  return bytes
}

export function readBmpHeader(bytes: Uint8Array): BmpHeader {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.toString("ascii", 0, 2) !== "BM") throw new Error("not a BMP file")
  return {
    width: view.readInt32LE(18),
    height: view.readInt32LE(22),
    bitsPerPixel: view.readUInt16LE(28),
    compression: view.readUInt32LE(30),
    coloursUsed: view.readUInt32LE(46),
    pixelOffset: view.readUInt32LE(10),
  }
}

export function bmpPixel(bytes: Uint8Array, x: number, y: number): readonly [number, number, number] {
  const header = readBmpHeader(bytes)
  if (header.bitsPerPixel !== 8) throw new Error("only 8-bit BMP files are read")
  const row = header.height - 1 - y
  const index = bytes[header.pixelOffset + row * rowStride(header.width) + x] ?? 0
  const entry = FILE_HEADER_BYTES + INFO_HEADER_BYTES + index * PALETTE_ENTRY_BYTES
  return [bytes[entry + 2] ?? 0, bytes[entry + 1] ?? 0, bytes[entry] ?? 0]
}
