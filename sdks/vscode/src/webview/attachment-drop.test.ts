import { describe, expect, it } from "bun:test"
import { TOO_LARGE_MESSAGE, ATTACHMENT_LIMITS } from "../panel/attachment-rules"
import { droppedUris, partition, readDroppedFile, uriListOf } from "./attachment-drop"

describe("dropped files", () => {
  it("reads a dropped file into an attachment", async () => {
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], "report.pdf", { type: "application/pdf" })
    const result = await readDroppedFile(file)
    expect(result.ok && result.attachment.mediaType).toBe("application/pdf")
    expect(result.ok && result.attachment.dataUrl.startsWith("data:application/pdf;base64,")).toBe(true)
  })

  it("refuses a dropped file over the per-file limit before reading it", async () => {
    const file = new File([new Uint8Array(ATTACHMENT_LIMITS.fileBytes + 1)], "large.png", { type: "image/png" })
    expect(await readDroppedFile(file)).toEqual({ ok: false, message: TOO_LARGE_MESSAGE })
  })

  it("keeps the files it can attach and reports the first refusal", async () => {
    const good = await readDroppedFile(new File(["# notes"], "notes.md", { type: "text/markdown" }))
    const bad = await readDroppedFile(
      new File([new Uint8Array([0x50, 0x4b])], "bundle.zip", { type: "application/zip" }),
    )
    const split = partition([good, bad])
    expect(split.attachments.map((attachment) => attachment.fileName)).toEqual(["notes.md"])
    expect(split.refusal).toContain("This file type cannot be sent")
  })
})

describe("files dropped from the explorer", () => {
  it("reads the editor's uri list and skips comments and blank lines", () => {
    expect(uriListOf("# comment\r\nfile:///repo/a.ts\n\nfile:///repo/b.png\n")).toEqual([
      "file:///repo/a.ts",
      "file:///repo/b.png",
    ])
  })

  it("prefers the editor's own uri list type", () => {
    const transfer = {
      getData: (type: string) =>
        type === "application/vnd.code.uri-list" ? "file:///repo/a.ts" : type === "text/uri-list" ? "file:///x" : "",
    }
    expect(droppedUris(transfer)).toEqual(["file:///repo/a.ts"])
    expect(droppedUris({ getData: () => "" })).toEqual([])
  })
})
