import { useParams } from "@solidjs/router"
import { useTurnSetup } from "@/context/turn-setup/turn-setup"
import { useModelCatalog } from "@/context/models/model-catalog"
import { useDirectoryClient } from "@/context/engine/directory-client"
import { useConversations } from "@/context/conversation/conversation-store"
import { sendVoicePrompt } from "@/utils/voice-prompt"

export function createLiveVoiceSpeaker() {
  const params = useParams()
  const turnSetup = useTurnSetup()
  const models = useModelCatalog()
  const dirClient = useDirectoryClient()
  const chats = useConversations()

  return async (text: string): Promise<string> => {
    const model = turnSetup.model.current()
    const agent = turnSetup.agent.current()
    const sessionId = params.id
    if (!model || !agent || !sessionId) return ""
    if (models.needsAuth(model.provider.id)) return ""
    return sendVoicePrompt({
      text,
      sessionId,
      client: dirClient.client,
      model: { providerId: model.provider.id, modelId: model.id },
      agent: turnSetup.agent.requested(),
      variant: turnSetup.model.variant.current(),
      getStatus: () => chats.data.session_status[sessionId],
      getMessages: () => chats.data.message[sessionId],
      getBlocks: (messageId: string) => chats.data.block[messageId],
    })
  }
}
