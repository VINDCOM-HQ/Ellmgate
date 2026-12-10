import { z } from "zod"
import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { allTranscriptPages } from "#lib/console-pages.ts"
import { consoleApiError, consoleFetch, readConsoleData, type ConsoleFetch } from "#lib/console-fetch.ts"

export const ASSISTANT_EVENTS_PATH = `${AssistantApi.BASE_PATH}/events`

type TranscriptPages = (path: string) => Promise<Response>

function jsonInit(method: string, body: unknown, idempotencyKey?: string): RequestInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey
  return { method, headers, body: JSON.stringify(body) }
}

export function parseAssistantEvent(raw: string): AssistantApi.Event | null {
  try {
    const parsed = AssistantApi.Event.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function createAssistantClient(
  fetchConsole: ConsoleFetch,
  transcriptPages: TranscriptPages,
  newKey: () => string = () => crypto.randomUUID(),
) {
  const sessionPath = AssistantApi.sessionPath
  return {
    status: async (): Promise<AssistantApi.Status> =>
      readConsoleData(
        await fetchConsole(`${AssistantApi.BASE_PATH}/status`),
        AssistantApi.Status,
        "Unable to load assistant status.",
      ),
    session: async (sessionId: string): Promise<AssistantApi.Session> =>
      readConsoleData(await fetchConsole(sessionPath(sessionId)), AssistantApi.Session, "Session not found"),
    sessions: async (): Promise<AssistantApi.Session[]> =>
      readConsoleData(
        await fetchConsole(`${AssistantApi.BASE_PATH}/sessions`),
        z.array(AssistantApi.Session),
        "Could not load the conversation.",
      ),
    clearSession: async (sessionId: string): Promise<void> => {
      const response = await fetchConsole(`${sessionPath(sessionId)}/messages`, { method: "DELETE" })
      if (!response.ok) throw await consoleApiError(response, "Could not clear the conversation.")
    },
    deleteSession: async (sessionId: string): Promise<void> => {
      const response = await fetchConsole(sessionPath(sessionId), { method: "DELETE" })
      if (!response.ok) throw await consoleApiError(response, "Could not delete the conversation.")
    },
    renameSession: async (sessionId: string, title: string): Promise<AssistantApi.Session> =>
      readConsoleData(
        await fetchConsole(sessionPath(sessionId), jsonInit("PATCH", { title })),
        AssistantApi.Session,
        "Could not rename the conversation.",
      ),
    createSession: async (body: AssistantApi.CreateSessionBody): Promise<AssistantApi.Session> =>
      readConsoleData(
        await fetchConsole(`${AssistantApi.BASE_PATH}/sessions`, jsonInit("POST", body, newKey())),
        AssistantApi.Session,
        "Could not start assistant session.",
      ),
    messages: async (sessionId: string): Promise<AssistantApi.Message[]> =>
      readConsoleData(
        await transcriptPages(`${sessionPath(sessionId)}/messages`),
        z.array(AssistantApi.Message),
        "Could not load the conversation.",
      ),
    startTurn: async (sessionId: string, body: AssistantApi.CreateTurnBody): Promise<AssistantApi.AcceptedTurn> =>
      readConsoleData(
        await fetchConsole(`${sessionPath(sessionId)}/turns`, jsonInit("POST", body, newKey())),
        AssistantApi.AcceptedTurn,
        "Assistant request failed",
      ),
    cancelTurn: async (sessionId: string, turnId: string): Promise<AssistantApi.Cancellation> =>
      readConsoleData(
        await fetchConsole(`${sessionPath(sessionId)}/turns/${turnId}/cancellation`, jsonInit("POST", {})),
        AssistantApi.Cancellation,
        "Could not stop the assistant.",
      ),
    startCompaction: async (sessionId: string): Promise<AssistantApi.AcceptedCompaction> =>
      readConsoleData(
        await fetchConsole(`${sessionPath(sessionId)}/compactions`, jsonInit("POST", {}, newKey())),
        AssistantApi.AcceptedCompaction,
        "Could not summarize the conversation.",
      ),
  }
}

export type AssistantClient = ReturnType<typeof createAssistantClient>

export const assistantClient = createAssistantClient(consoleFetch, allTranscriptPages)
