import { describe, it, expect } from "bun:test"
import { reduce, initialState, hasUnsupportedAttachments, type ChatState } from "./store"
import { apply, frame } from "./store.test-support"

describe("attachments", () => {
  const agents = [
    { name: "vision", fileInput: { image: true, pdf: false } },
    { name: "text", fileInput: { image: false, pdf: false } },
  ]
  const vision = { ...initialState, agents, selectedAgent: "vision" }
  const notes = {
    fileName: "notes.md",
    mediaType: "text/markdown",
    dataUrl: "data:text/markdown;base64,IyBub3Rlcw==",
    size: 7,
  }
  const image = (size: number) => ({
    fileName: "shot.png",
    mediaType: "image/png",
    dataUrl: "data:image/png;base64,iVBORw0KGgo=",
    size,
  })

  it("adds attachments from the host and removes one on request", () => {
    const added = apply(vision, { type: "attachments.added", attachments: [notes, image(10)] })
    expect(added.attachments.map((attachment) => attachment.fileName)).toEqual(["notes.md", "shot.png"])
    const removed = reduce(added, { kind: "removeAttachment", index: 0 })
    expect(removed.attachments.map((attachment) => attachment.fileName)).toEqual(["shot.png"])
  })

  it("refuses attachments that would go over the gateway's limits and keeps the ones already added", () => {
    const seeded = reduce(vision, { kind: "addAttachments", attachments: [image(10 * 1024 * 1024)] })
    const over = reduce(seeded, {
      kind: "addAttachments",
      attachments: [image(10 * 1024 * 1024), image(10 * 1024 * 1024), image(1)],
    })
    expect(over.attachments).toHaveLength(1)
    expect(over.error).toBe(
      "The attachments are larger, or more numerous, than the gateway accepts. Remove some and try again.",
    )
  })

  it("keeps text files and refuses images when the selected agent uses a text-only model", () => {
    const text = reduce(vision, { kind: "selectAgent", agent: "text" })
    const result = reduce(text, { kind: "addAttachments", attachments: [notes, image(10)] })
    expect(result.attachments).toEqual([notes])
    expect(result.error).toContain("unsupported by this model")
  })

  it("keeps a staged image when switching agents and detects when it cannot be sent", () => {
    const draft = reduce(vision, { kind: "addAttachments", attachments: [image(10)] })
    const text = reduce(draft, { kind: "selectAgent", agent: "text" })
    expect(text.attachments).toEqual(draft.attachments)
    expect(hasUnsupportedAttachments(text)).toBe(true)
    expect(hasUnsupportedAttachments(reduce(text, { kind: "selectAgent", agent: "vision" }))).toBe(false)
  })

  it("shows a refusal from the host", () => {
    const refused = apply(initialState, { type: "attachments.refused", message: "This file type cannot be sent." })
    expect(refused.error).toBe("This file type cannot be sent.")
  })

  it("clears the attachments once the prompt is sent", () => {
    const added = apply(initialState, { type: "attachments.added", attachments: [notes] })
    expect(reduce(added, { kind: "submit" }).attachments).toEqual([])
  })

  const refusedTurn = (message: string) =>
    apply(
      { ...initialState, streaming: true },
      frame("session.turn.failed", { sessionId: "sn_1", error: { code: "attachment_refused", message } }),
    )

  it("shows the engine's refusal when the attachment policy turns attachments off", () => {
    const message = "Your organisation does not allow attachments. Remove the attachment and try again."
    expect(refusedTurn(message).error).toBe(message)
  })

  it("shows the engine's refusal when the attachments are over the policy limits", () => {
    const message = "The attachments are larger, or more numerous, than your organisation's attachment policy allows."
    expect(refusedTurn(message).error).toBe(message)
  })

  it("shows the engine's refusal when the policy does not allow the file type", () => {
    const message = "Your organisation's attachment policy does not allow this file type."
    expect(refusedTurn(message).error).toBe(message)
  })

  it("shows the engine's refusal when the model does not accept the attachment", () => {
    const message = "This model does not accept images. Choose a model that does, or remove the image."
    const next = refusedTurn(message)
    expect(next.error).toBe(message)
    expect(next.streaming).toBe(false)
  })

  it("shows the engine's refusal when the attachment scanner rejects the attachment", () => {
    const message = "The attachment scanner rejected this attachment."
    expect(refusedTurn(message).error).toBe(message)
  })

  it("tells the user when earlier files were left out of a request", () => {
    const next = apply(initialState, frame("session.attachments.omitted", { sessionId: "sn_1", omittedCount: 2 }))
    expect(next.notice).toContain("2 files attached earlier in this session were left out")
    expect(next.error).toBeUndefined()
  })
})
