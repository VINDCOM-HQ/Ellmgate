import { renderText, renderValue, type RenderScope } from "../case/render"
import { Fixture } from "../case/fixtures"
import { ControlCase } from "../case/schema"

export type TurnAttachment = { readonly filename: string; readonly mimeType: string; readonly dataBase64: string }

function inline(attachment: ControlCase.InlineAttachment, scope: RenderScope): ControlCase.InlineAttachment {
  return ControlCase.InlineAttachment.parse(renderValue(attachment, scope))
}

export function attachmentUrl(attachment: ControlCase.Attachment, scope: RenderScope): string {
  if (ControlCase.isRemoteImage(attachment)) return renderText(attachment.url, scope)
  const rendered = inline(attachment, scope)
  return Fixture.dataUrl(rendered.fixture, rendered.mimeType ?? Fixture.mimeType(rendered.fixture))
}

export function turnAttachment(
  attachment: ControlCase.InlineAttachment,
  scope: RenderScope,
  index: number,
): TurnAttachment {
  const rendered = inline(attachment, scope)
  return {
    filename: rendered.filename ?? `attachment-${index + 1}.${Fixture.extension(rendered.fixture)}`,
    mimeType: rendered.mimeType ?? Fixture.mimeType(rendered.fixture),
    dataBase64: Fixture.base64(rendered.fixture),
  }
}

export function turnAttachments(messages: readonly ControlCase.Message[], scope: RenderScope): TurnAttachment[] {
  const attached = messages.flatMap((message) => message.attachments)
  const remote = attached.filter(ControlCase.isRemoteImage)
  if (remote.length > 0) throw new Error("the WebUI turn carries only inline attachments, never a remote image URL")
  return attached
    .filter((attachment): attachment is ControlCase.InlineAttachment => !ControlCase.isRemoteImage(attachment))
    .map((attachment, index) => turnAttachment(attachment, scope, index))
}

export function chatContent(message: ControlCase.Message, scope: RenderScope): unknown {
  const text = renderText(message.content, scope)
  if (message.attachments.length === 0) return text
  return [
    { type: "text", text },
    ...message.attachments.map((attachment) => ({
      type: "image_url",
      image_url: { url: attachmentUrl(attachment, scope) },
    })),
  ]
}

export function responsesContent(message: ControlCase.Message, scope: RenderScope): unknown {
  const text = renderText(message.content, scope)
  if (message.role === "assistant") return [{ type: "output_text", text }]
  if (message.role === "system") return text
  return [
    { type: "input_text", text },
    ...message.attachments.map((attachment) => ({ type: "input_image", image_url: attachmentUrl(attachment, scope) })),
  ]
}
