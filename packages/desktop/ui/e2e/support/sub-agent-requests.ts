import type { Page, Route } from "@playwright/test"
import type { ApprovalRequest, QuestionPrompt } from "@ellmgate-ai/sdk"
import { E2E_EID, newLog, type RequestLog } from "./policy-engine"

export const SUB_AGENT = "explore"
export const SUB_AGENT_QUESTION = "Which folder holds the test fixtures?"
export const SUB_AGENT_COMMAND = "git log --oneline -5"

const childSession = E2E_EID("sn", 101)

export function subAgentQuestion(rootSessionId: string): QuestionPrompt {
  return {
    id: E2E_EID("qn", 101),
    sessionId: childSession,
    rootSessionId,
    agent: SUB_AGENT,
    items: [
      {
        text: SUB_AGENT_QUESTION,
        heading: "Fixtures",
        choices: [
          { label: "tests/fixtures", description: "Next to the unit tests." },
          { label: "e2e/support", description: "Beside the browser journeys." },
        ],
        allowCustom: false,
      },
    ],
  }
}

export function subAgentApproval(rootSessionId: string): ApprovalRequest {
  return {
    id: E2E_EID("ap", 101),
    sessionId: childSession,
    rootSessionId,
    agent: SUB_AGENT,
    permission: "bash",
    patterns: [SUB_AGENT_COMMAND],
    metadata: { mcp: false, severity: "normal", sessionApproval: false },
    alwaysPatterns: [],
    allowForSession: false,
  }
}

const answered = (route: Route, log: RequestLog) => {
  const request = route.request()
  log.requests.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() })
  return route.fulfill({ status: 204, body: "" })
}

export async function offerQuestions(page: Page, questions: readonly QuestionPrompt[]): Promise<RequestLog> {
  const log = newLog()
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/questions"),
    (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: questions }) })
        : route.fallback(),
  )
  await page.route(/\/api\/v1\/questions\/[^/]+\/answer$/, (route) => answered(route, log))
  return log
}
