import {
  zAgentSession,
  zHarnessLesson,
  zListLessonsResponse,
  zListSubAgentsResponse,
  zListTriggerResultsResponse,
} from "@ellmgate-ai/sdk/engine-zod"
import type { EngineRequest, EngineResponse } from "../session-export/client"
import { engineDataOf } from "./engine-v1"
import type { AgentSession, HarnessLesson, SubAgentRun, TriggerResult } from "./harness-types"

export type { AgentSession, HarnessLesson, SessionUsage, SubAgentRun, TriggerResult } from "./harness-types"

const LESSON_ID = zHarnessLesson.shape.id

async function bodyOf(response: EngineResponse): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function sessionPath(sessionId: string, rest = ""): string {
  return `/sessions/${encodeURIComponent(sessionId)}${rest}`
}

export class HarnessClient {
  constructor(private readonly request: EngineRequest) {}

  async subAgents(sessionId: string): Promise<SubAgentRun[] | undefined> {
    const response = await this.request(sessionPath(sessionId, "/sub-agents"), { method: "GET" })
    if (!response.ok) return undefined
    const parsed = zListSubAgentsResponse.safeParse(await bodyOf(response))
    return parsed.success ? parsed.data.data : undefined
  }

  async triggerResults(sessionId: string): Promise<TriggerResult[] | undefined> {
    const response = await this.request(sessionPath(sessionId, "/trigger-results"), { method: "GET" })
    if (!response.ok) return undefined
    const parsed = zListTriggerResultsResponse.safeParse(await bodyOf(response))
    return parsed.success ? parsed.data.data : undefined
  }

  async session(sessionId: string): Promise<AgentSession | undefined> {
    const response = await this.request(sessionPath(sessionId), { method: "GET" })
    if (!response.ok) return undefined
    const session = zAgentSession.safeParse(engineDataOf(await bodyOf(response)))
    return session.success ? session.data : undefined
  }

  async lessons(): Promise<HarnessLesson[] | undefined> {
    const response = await this.request("/lessons", { method: "GET" })
    if (!response.ok) return undefined
    const parsed = zListLessonsResponse.safeParse(await bodyOf(response))
    return parsed.success ? parsed.data.data : undefined
  }

  keepLesson(lessonId: string): Promise<boolean> {
    return this.onLesson(lessonId, "POST", "/confirmation")
  }

  discardLesson(lessonId: string): Promise<boolean> {
    return this.onLesson(lessonId, "POST", "/dismissal")
  }

  deleteLesson(lessonId: string): Promise<boolean> {
    return this.onLesson(lessonId, "DELETE", "")
  }

  async clearLessons(): Promise<boolean> {
    const response = await this.request("/lessons", { method: "DELETE" })
    return response.ok
  }

  private async onLesson(lessonId: string, method: "POST" | "DELETE", rest: string): Promise<boolean> {
    if (!LESSON_ID.safeParse(lessonId).success) return false
    const response = await this.request(`/lessons/${encodeURIComponent(lessonId)}${rest}`, { method })
    return response.ok
  }
}
