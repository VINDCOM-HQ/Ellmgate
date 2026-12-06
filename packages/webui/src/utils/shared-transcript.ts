import type { SharedMessage, SharedMessagePage } from "@/api/gateway-client"

export const SHARED_TRANSCRIPT_PAGE_CAP = 20

export type SharedTranscript = {
  readonly messages: readonly SharedMessage[]
  readonly nextCursor: string | null
  readonly pages: number
}

export function firstTranscript(page: SharedMessagePage): SharedTranscript {
  return { messages: page.data, nextCursor: page.nextCursor, pages: 1 }
}

export function withOlderPage(transcript: SharedTranscript, page: SharedMessagePage): SharedTranscript {
  return {
    messages: [...page.data, ...transcript.messages],
    nextCursor: page.nextCursor,
    pages: transcript.pages + 1,
  }
}

export function canLoadOlder(transcript: SharedTranscript): boolean {
  return transcript.nextCursor !== null && transcript.pages < SHARED_TRANSCRIPT_PAGE_CAP
}

export function stoppedAtCap(transcript: SharedTranscript): boolean {
  return transcript.nextCursor !== null && transcript.pages >= SHARED_TRANSCRIPT_PAGE_CAP
}
