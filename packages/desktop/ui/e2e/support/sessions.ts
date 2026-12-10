import { expect } from "@playwright/test"
import type { EngineClient } from "./engine"
import { assistantText } from "./transcript"

export type TestSession = { readonly id: string; readonly title: string }

export async function createSession(engine: EngineClient, title: string): Promise<TestSession> {
  const created = (await engine.createSession({ createSessionRequest: { title } })).data?.data
  if (!created?.id) throw new Error(`The engine did not return an id for session "${title}"`)
  return created
}

export async function deleteSession(engine: EngineClient, sessionId: string): Promise<void> {
  await engine.deleteSession({ sessionId }).catch(() => undefined)
}

export async function withSession<T>(
  engine: EngineClient,
  title: string,
  run: (session: TestSession) => Promise<T>,
): Promise<T> {
  const session = await createSession(engine, title)
  try {
    return await run(session)
  } finally {
    await deleteSession(engine, session.id)
  }
}

export async function withSessions<T>(
  engine: EngineClient,
  titles: readonly string[],
  run: (sessions: readonly TestSession[]) => Promise<T>,
): Promise<T> {
  const sessions = await Promise.all(titles.map((title) => createSession(engine, title)))
  try {
    return await run(sessions)
  } finally {
    await Promise.all(sessions.map((session) => deleteSession(engine, session.id)))
  }
}

async function messageCount(engine: EngineClient, sessionId: string): Promise<number> {
  const messages = (await engine.listMessages({ sessionId, limit: 1 })).data?.data ?? []
  return messages.length
}

export async function seedUserMessage(
  engine: EngineClient,
  sessionId: string,
  text: string,
  timeout = 30_000,
): Promise<void> {
  await engine.startTurn({ sessionId, sendMessageRequest: { noReply: true, blocks: [{ type: "text", text }] } })
  await expect.poll(() => messageCount(engine, sessionId), { timeout }).toBeGreaterThan(0)
}

export async function sessionReplyText(engine: EngineClient, sessionId: string): Promise<string> {
  const messages = (await engine.listMessages({ sessionId, limit: 500 })).data?.data ?? []
  return assistantText(messages)
}

export async function sessionHasSummary(engine: EngineClient, sessionId: string): Promise<boolean> {
  const messages = (await engine.listMessages({ sessionId, limit: 500 })).data?.data ?? []
  return messages.some((message) => message.role === "assistant" && message.isSummary === true)
}

export async function sessionSnapshot(engine: EngineClient, sessionId: string) {
  return engine
    .getSession({ sessionId })
    .then((response) => response.data?.data)
    .catch(() => undefined)
}

export function uniqueLabel(prefix: string): string {
  return `${prefix} ${Date.now()}`
}
