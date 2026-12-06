import type { AttachmentBlockInput, MessageBlock } from "@ellmgate-ai/sdk"
import { Eid } from "@ellmgate-ai/util/eid"
import type { ImageAttachmentPart } from "@/context/composer/draft-model"

type CommandAttachment = Pick<ImageAttachmentPart, "mime" | "dataUrl" | "filename">

type CommandPartsInput = {
  commandName: string
  args: string
  images: CommandAttachment[]
  sessionId: string
  messageId: string
}

export function commandInvocation(commandName: string, args: string): string {
  const tail = args.trim()
  return tail ? `/${commandName} ${tail}` : `/${commandName}`
}

export function buildCommandParts(input: CommandPartsInput) {
  const binding = { sessionId: input.sessionId, messageId: input.messageId }
  const invocationBlockId = Eid.mint("block")
  const attachments = input.images.map(
    ({ mime, dataUrl, filename }): AttachmentBlockInput & { id: string; type: "attachment" } => ({
      id: Eid.mint("block"),
      type: "attachment",
      mediaType: mime,
      url: dataUrl,
      fileName: filename,
    }),
  )
  const echo: MessageBlock = {
    id: invocationBlockId,
    type: "text",
    text: commandInvocation(input.commandName, input.args),
    ignored: true,
    order: 0,
    ...binding,
  }
  const optimisticBlocks: MessageBlock[] = [
    echo,
    ...attachments.map((block, index): MessageBlock => ({ ...block, ...binding, order: index + 1 })),
  ]
  return { attachments, optimisticBlocks, invocationBlockId }
}
