import { z } from "zod"
import { TEST_LIMITS, TEST_MODELS, TEST_PROVIDER } from "../e2e/support/test-models"

export const FAKE_REPLY = "Scripted e2e reply."
export const ECHO_INSTRUCTION = /Reply with exactly:\s*(\S+)/

const TURNS_PATH = /^\/api\/v1\/sessions\/[^/]+\/turns$/
const CHARS_PER_TOKEN = 4

const TurnMessage = z.object({ role: z.string(), content: z.string().nullish() })
const TurnBody = z.object({ messages: z.array(TurnMessage) })
type TurnBody = z.infer<typeof TurnBody>

export type FakeGateway = { url: string; token: string; stop: () => void }

export function scriptedReply(body: TurnBody): string {
  const lastUser = body.messages.findLast((message) => message.role === "user")
  const echoed = ECHO_INSTRUCTION.exec(lastUser?.content ?? "")?.[1]
  return echoed ?? FAKE_REPLY
}

export function promptTokens(body: TurnBody): number {
  const characters = body.messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0)
  return Math.max(1, Math.ceil(characters / CHARS_PER_TOKEN))
}

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

export function turnStream(body: TurnBody): string {
  const reply = scriptedReply(body)
  return [
    frame("turn.text.appended", { content: reply }),
    frame("turn.usage.reported", {
      promptTokens: promptTokens(body),
      completionTokens: Math.ceil(reply.length / CHARS_PER_TOKEN),
    }),
    frame("turn.finished", { finishReason: "stop" }),
  ].join("")
}

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: code, status } }, { status, headers: { "x-ellmgate-error-code": code } })

async function readTurn(request: Request): Promise<TurnBody | undefined> {
  const parsed = TurnBody.safeParse(await request.json().catch(() => undefined))
  return parsed.success ? parsed.data : undefined
}

export async function answerGatewayRequest(request: Request, token: string): Promise<Response> {
  const path = new URL(request.url).pathname
  if (request.method !== "POST" || !TURNS_PATH.test(path)) return refusal(404, "not_found")
  if (request.headers.get("authorization") !== `Bearer ${token}`) return refusal(401, "unauthorized")
  const body = await readTurn(request)
  if (!body) return refusal(400, "invalid_request")
  return new Response(turnStream(body), {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}

export function developerProviders(): Record<string, unknown> {
  const models = Object.fromEntries(
    TEST_MODELS.map((model) => [
      model.id,
      { name: model.name, limit: { context: TEST_LIMITS.contextTokens, output: TEST_LIMITS.outputTokens } },
    ]),
  )
  return { [TEST_PROVIDER.id]: { name: TEST_PROVIDER.name, defaultModel: TEST_MODELS[0]?.id, models } }
}

export function fakeModelEnvironment(gateway: Pick<FakeGateway, "url" | "token">): Record<string, string> {
  return {
    ELLMGATE_GATEWAY_URL: gateway.url,
    ELLMGATE_GATEWAY_TOKEN: gateway.token,
    ELLMGATE_DEV_PROVIDERS: JSON.stringify(developerProviders()),
  }
}

export function startFakeGateway(hostname: string): FakeGateway {
  const token = crypto.randomUUID()
  const server = Bun.serve({ hostname, port: 0, fetch: (request) => answerGatewayRequest(request, token) })
  return { url: `http://${hostname}:${server.port}`, token, stop: () => server.stop(true) }
}
