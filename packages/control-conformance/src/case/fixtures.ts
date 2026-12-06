import { deflateSync } from "node:zlib"
import { z } from "zod"

export namespace Fixture {
  export const MAX_PNG_SIDE = 512
  export const MAX_PAD_BYTES = 8 * 1024 * 1024

  export const Png = z.strictObject({
    type: z.literal("png"),
    width: z.number().int().min(1).max(MAX_PNG_SIDE).default(1),
    height: z.number().int().min(1).max(MAX_PNG_SIDE).default(1),
    colour: z
      .string()
      .regex(/^#[0-9a-f]{6}$/)
      .default("#3c8dbc"),
    padToBytes: z.number().int().min(0).max(MAX_PAD_BYTES).default(0),
  })

  export const Pdf = z.strictObject({
    type: z.literal("pdf"),
    text: z.string().min(1).max(2000).default("Conformance attachment"),
  })

  export const Text = z.strictObject({
    type: z.literal("text"),
    text: z.string().min(1).max(65_536).default("Conformance attachment"),
  })

  export const Schema = z.discriminatedUnion("type", [Png, Pdf, Text])
  export type Fixture = z.infer<typeof Schema>

  const MIME: Readonly<Record<Fixture["type"], string>> = {
    png: "image/png",
    pdf: "application/pdf",
    text: "text/plain",
  }

  const EXTENSION: Readonly<Record<Fixture["type"], string>> = { png: "png", pdf: "pdf", text: "txt" }

  export function mimeType(fixture: Fixture): string {
    return MIME[fixture.type]
  }

  export function extension(fixture: Fixture): string {
    return EXTENSION[fixture.type]
  }

  export function isImage(fixture: Fixture): boolean {
    return fixture.type === "png"
  }

  const CRC_TABLE = Array.from({ length: 256 }, (_, index) =>
    Array.from({ length: 8 }).reduce<number>((crc) => (crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1), index),
  )

  export function crc32(bytes: Uint8Array): number {
    const crc = bytes.reduce((current, byte) => (CRC_TABLE[(current ^ byte) & 0xff] ?? 0) ^ (current >>> 8), 0xffffffff)
    return (crc ^ 0xffffffff) >>> 0
  }

  function uint32(value: number): Uint8Array {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, value >>> 0)
    return bytes
  }

  function concat(parts: readonly Uint8Array[]): Uint8Array {
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const out = new Uint8Array(total)
    parts.reduce((offset, part) => {
      out.set(part, offset)
      return offset + part.length
    }, 0)
    return out
  }

  function chunk(type: string, data: Uint8Array): Uint8Array {
    const typed = concat([new TextEncoder().encode(type), data])
    return concat([uint32(data.length), typed, uint32(crc32(typed))])
  }

  const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const CHUNK_OVERHEAD = 12
  const COMMENT_KEYWORD = "Comment\0"

  function header(width: number, height: number): Uint8Array {
    return concat([uint32(width), uint32(height), new Uint8Array([8, 2, 0, 0, 0])])
  }

  function pixels(png: z.infer<typeof Png>): Uint8Array {
    const rgb = [1, 3, 5].map((start) => Number.parseInt(png.colour.slice(start, start + 2), 16))
    const row = [0, ...Array.from({ length: png.width }).flatMap(() => rgb)]
    return deflateSync(new Uint8Array(Array.from({ length: png.height }).flatMap(() => row)))
  }

  function padding(current: number, target: number): Uint8Array[] {
    const keyword = new TextEncoder().encode(COMMENT_KEYWORD)
    const missing = target - current - CHUNK_OVERHEAD - keyword.length
    if (missing <= 0) return []
    return [chunk("tEXt", concat([keyword, new Uint8Array(missing).fill(0x78)]))]
  }

  export function png(input: z.input<typeof Png>): Uint8Array {
    const spec = Png.parse(input)
    const head = concat([PNG_SIGNATURE, chunk("IHDR", header(spec.width, spec.height))])
    const tail = concat([chunk("IDAT", pixels(spec)), chunk("IEND", new Uint8Array(0))])
    return concat([head, ...padding(head.length + tail.length, spec.padToBytes), tail])
  }

  function pdfText(text: string): string {
    return text
      .replace(/[^\x20-\x7e]/g, "?")
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)")
  }

  export function pdf(text: string): Uint8Array {
    const content = `BT /F1 12 Tf 20 100 Td (${pdfText(text)}) Tj ET`
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    const head = "%PDF-1.4\n"
    const bodies = objects.map((body, index) => `${index + 1} 0 obj\n${body}\nendobj\n`)
    const offsets = bodies.reduce<number[]>(
      (list, _body, index) => [
        ...list,
        index === 0 ? head.length : (list[index - 1] ?? 0) + (bodies[index - 1] ?? "").length,
      ],
      [],
    )
    const xrefAt = head.length + bodies.join("").length
    const xref = [
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
      ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`),
    ].join("")
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
    return new TextEncoder().encode(`${head}${bodies.join("")}${xref}${trailer}`)
  }

  export function bytes(fixture: Fixture): Uint8Array {
    if (fixture.type === "png") return png(fixture)
    if (fixture.type === "pdf") return pdf(fixture.text)
    return new TextEncoder().encode(fixture.text)
  }

  export function base64(fixture: Fixture): string {
    return Buffer.from(bytes(fixture)).toString("base64")
  }

  export function dataUrl(fixture: Fixture, mime: string = mimeType(fixture)): string {
    return `data:${mime};base64,${base64(fixture)}`
  }
}
