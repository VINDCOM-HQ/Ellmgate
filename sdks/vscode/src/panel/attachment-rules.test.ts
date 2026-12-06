import { describe, expect, it } from "bun:test"
import {
  ATTACHMENT_LIMITS,
  PromptAttachment,
  TOO_LARGE_MESSAGE,
  TYPE_MESSAGE,
  attachmentBlock,
  attachmentFromBytes,
  attachmentName,
  attachmentsRefusal,
  base64Of,
  mediaTypeFor,
  omittedNotice,
  selectionName,
  textAttachment,
} from "./attachment-rules"

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

function attached(name: string, bytes: Uint8Array, declared?: string): PromptAttachment {
  const result = attachmentFromBytes(name, bytes, declared)
  if (!result.ok) throw new Error(result.message)
  return result.attachment
}

describe("attachment types", () => {
  it("carries images, PDFs and text the way the engine and gateway do", () => {
    expect(mediaTypeFor("shot.PNG")).toBe("image/png")
    expect(mediaTypeFor("photo.jpeg")).toBe("image/jpeg")
    expect(mediaTypeFor("report.pdf")).toBe("application/pdf")
    expect(mediaTypeFor("notes.md")).toBe("text/markdown")
    expect(mediaTypeFor("config.yml")).toBe("application/yaml")
    expect(mediaTypeFor("main.rs")).toBe("text/plain")
    expect(mediaTypeFor("Makefile")).toBe("text/plain")
    expect(mediaTypeFor("anything", "image/webp")).toBe("image/webp")
  })

  it("refuses a type the gateway cannot carry", () => {
    expect(mediaTypeFor("bundle.zip")).toBeUndefined()
    expect(mediaTypeFor("movie.bin", "video/mp4")).toBeUndefined()
    expect(attachmentFromBytes("bundle.zip", new Uint8Array([0x50, 0x4b]))).toEqual({
      ok: false,
      message: TYPE_MESSAGE,
    })
  })

  it("refuses a text file that is not valid UTF-8", () => {
    expect(attachmentFromBytes("notes.txt", new Uint8Array([0xff, 0xfe, 0xfd]))).toEqual({
      ok: false,
      message: TYPE_MESSAGE,
    })
  })
})

describe("attachment data", () => {
  it("encodes the bytes as the data URL the engine reads", () => {
    const attachment = attached("shot.png", PNG)
    expect(attachment.mediaType).toBe("image/png")
    expect(attachment.size).toBe(PNG.length)
    expect(attachment.dataUrl).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`)
    expect(PromptAttachment.safeParse(attachment).success).toBe(true)
  })

  it("encodes a large file in chunks without losing bytes", () => {
    const bytes = new Uint8Array(200_000).map((_, index) => index % 251)
    expect(base64Of(bytes)).toBe(Buffer.from(bytes).toString("base64"))
  })

  it("sends a file as an attachment block of the engine API", () => {
    expect(attachmentBlock(attached("shot.png", PNG))).toEqual({
      type: "attachment",
      mediaType: "image/png",
      fileName: "shot.png",
      url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`,
    })
  })

  it("keeps only the last path segment of a file name and strips control characters", () => {
    expect(attachmentName("C:\\Users\\me\\shot.png")).toBe("shot.png")
    expect(attachmentName("../up/x.png")).toBe("x.png")
    expect(attachmentName("a`b\u0007c.txt")).toBe("abc.txt")
    expect(attachmentName("..")).toBe("attachment")
  })

  it("names a selection after its file and lines", () => {
    expect(selectionName("main.rs", 10, 20)).toBe("main-lines-10-20.rs")
    expect(selectionName("Makefile", 3, 3)).toBe("Makefile-line-3.txt")
  })

  it("attaches editor text as a text file", () => {
    const result = textAttachment("main.rs", "fn main() {}")
    expect(result.ok && result.attachment.mediaType).toBe("text/plain")
    const markdown = textAttachment("notes.md", "# notes")
    expect(markdown.ok && markdown.attachment.mediaType).toBe("text/markdown")
  })

  it("refuses a data URL that does not carry the declared type", () => {
    const attachment = attached("shot.png", PNG)
    expect(PromptAttachment.safeParse({ ...attachment, mediaType: "application/pdf" }).success).toBe(false)
    expect(PromptAttachment.safeParse({ ...attachment, dataUrl: "https://example.com/x.png" }).success).toBe(false)
  })
})

describe("attachment limits", () => {
  const sized = (size: number, mediaType = "image/png") => ({ mediaType, size })

  it("allows what the gateway accepts", () => {
    expect(attachmentsRefusal([])).toBeUndefined()
    expect(attachmentsRefusal([sized(ATTACHMENT_LIMITS.fileBytes), sized(ATTACHMENT_LIMITS.fileBytes)])).toBeUndefined()
    expect(attachmentsRefusal(Array.from({ length: ATTACHMENT_LIMITS.count }, () => sized(10)))).toBeUndefined()
  })

  it("refuses more files, larger files or more text than the gateway accepts", () => {
    expect(attachmentsRefusal(Array.from({ length: ATTACHMENT_LIMITS.count + 1 }, () => sized(10)))).toBe(
      TOO_LARGE_MESSAGE,
    )
    expect(attachmentsRefusal([sized(ATTACHMENT_LIMITS.fileBytes + 1)])).toBe(TOO_LARGE_MESSAGE)
    expect(attachmentsRefusal([1, 2, 3, 4].map(() => sized(ATTACHMENT_LIMITS.fileBytes)))).toBe(TOO_LARGE_MESSAGE)
    expect(attachmentsRefusal([sized(ATTACHMENT_LIMITS.textBytes, "text/plain"), sized(1, "text/markdown")])).toBe(
      TOO_LARGE_MESSAGE,
    )
    expect(attachmentFromBytes("big.png", new Uint8Array(ATTACHMENT_LIMITS.fileBytes + 1))).toEqual({
      ok: false,
      message: TOO_LARGE_MESSAGE,
    })
  })

  it("refuses a type the gateway cannot carry", () => {
    expect(attachmentsRefusal([sized(10, "application/zip")])).toBe(TYPE_MESSAGE)
  })
})

describe("files left out of a request", () => {
  it("counts the earlier files the engine or gateway left out", () => {
    expect(omittedNotice(0)).toBeUndefined()
    expect(omittedNotice(1)).toContain("1 file attached earlier")
    expect(omittedNotice(4)).toContain("4 files attached earlier")
  })
})
