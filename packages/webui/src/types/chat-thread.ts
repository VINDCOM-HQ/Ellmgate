export type ThreadSession = {
  id: string
  title: string
  time: { created: number; updated: number }
}

export type ThreadTokens = {
  input: number
  output: number
  cache: { read: number; write: number }
}

export type ThreadUserMessage = {
  id: string
  sessionId: string
  role: "user"
  time: { created: number }
  agent: string
  model: { providerId: string; modelId: string }
}

export type ThreadAssistantMessage = {
  id: string
  sessionId: string
  role: "assistant"
  personaName?: string
  time: { created: number }
  parentId: string
  modelId: string
  providerId: string
  tokens: ThreadTokens
  finish?: string
  error?: { message: string }
}

export type ThreadMessage = ThreadUserMessage | ThreadAssistantMessage

export type ThreadTextBlock = {
  id: string
  sessionId: string
  messageId: string
  type: "text"
  text: string
  synthetic?: boolean
}

export type ThreadFileBlock = {
  id: string
  sessionId: string
  messageId: string
  type: "file"
  mime: string
  filename?: string
  url: string
}

export type ThreadBlock = ThreadTextBlock | ThreadFileBlock

export type ThreadTextInput = { type: "text"; text: string }

export type ThreadFileInput = { type: "file"; mime: string; filename?: string; url: string }

export type ThreadBlockInput = ThreadTextInput | ThreadFileInput

export type ThreadRow = { info: ThreadMessage; parts: ThreadBlock[] }
