import { describe, expect, it } from "bun:test"
import { inflateSync } from "node:zlib"
import { durationMs } from "./duration"
import { Fixture } from "./fixtures"

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

type Chunk = { readonly type: string; readonly data: Uint8Array; readonly crcOk: boolean }

function chunks(png: Uint8Array): Chunk[] {
  const found: Chunk[] = []
  let offset = 8
  while (offset < png.length) {
    const length = view(png).getUint32(offset)
    const typed = png.slice(offset + 4, offset + 8 + length)
    const crc = view(png).getUint32(offset + 8 + length)
    found.push({
      type: new TextDecoder().decode(typed.slice(0, 4)),
      data: typed.slice(4),
      crcOk: Fixture.crc32(typed) === crc,
    })
    offset += 12 + length
  }
  return found
}

describe("generated attachment fixtures", () => {
  it("computes the standard CRC-32", () => {
    expect(Fixture.crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926)
  })

  it("makes a valid PNG of the requested size and colour", () => {
    const png = Fixture.png({ type: "png", width: 3, height: 2, colour: "#ff0080" })
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const parts = chunks(png)
    expect(parts.map((part) => part.type)).toEqual(["IHDR", "IDAT", "IEND"])
    expect(parts.every((part) => part.crcOk)).toBe(true)
    const header = parts[0]?.data ?? new Uint8Array()
    expect(view(header).getUint32(0)).toBe(3)
    expect(view(header).getUint32(4)).toBe(2)
    const raw = inflateSync(parts[1]?.data ?? new Uint8Array())
    expect(raw.length).toBe(2 * (1 + 3 * 3))
    expect([...raw.slice(1, 4)]).toEqual([0xff, 0x00, 0x80])
  })

  it("pads a PNG to at least the requested size with a valid text chunk", () => {
    const png = Fixture.png({ type: "png", padToBytes: 5000 })
    expect(png.length).toBe(5000)
    const parts = chunks(png)
    expect(parts.map((part) => part.type)).toEqual(["IHDR", "tEXt", "IDAT", "IEND"])
    expect(parts.every((part) => part.crcOk)).toBe(true)
  })

  it("makes a one-page PDF whose cross-reference table points at each object", () => {
    const pdf = new TextDecoder().decode(Fixture.pdf("Quarterly (draft) \\ notes"))
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true)
    expect(pdf).toContain("(Quarterly \\(draft\\) \\\\ notes) Tj")
    const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(5)
    offsets.forEach((offset, index) => expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj`)).toBe(true))
    const startxref = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1])
    expect(pdf.slice(startxref).startsWith("xref")).toBe(true)
  })

  it("names each fixture's type and builds data URLs", () => {
    const text = Fixture.Schema.parse({ type: "text", text: "hello" })
    expect(Fixture.mimeType(text)).toBe("text/plain")
    expect(Fixture.extension(text)).toBe("txt")
    expect(Fixture.dataUrl(text)).toBe(`data:text/plain;base64,${Buffer.from("hello").toString("base64")}`)
    expect(Fixture.dataUrl(text, "image/png").startsWith("data:image/png;base64,")).toBe(true)
    expect(Fixture.isImage(Fixture.Schema.parse({ type: "png" }))).toBe(true)
  })
})

describe("clock durations", () => {
  it("reads ISO 8601 durations into milliseconds", () => {
    expect(durationMs("PT2H")).toBe(7_200_000)
    expect(durationMs("P1DT30M")).toBe(86_400_000 + 1_800_000)
    expect(durationMs("PT90S")).toBe(90_000)
  })

  it("refuses empty, zero, malformed and over-long durations", () => {
    for (const text of ["P", "PT", "PT0S", "2H", "PT-1H", "P1Y", "P401D", "PT1.5H"]) expect(durationMs(text)).toBeNull()
  })
})
