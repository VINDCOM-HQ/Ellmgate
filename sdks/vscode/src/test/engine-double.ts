import * as http from "http"
import type { AddressInfo } from "net"
import * as vscode from "vscode"
import { z } from "zod"

const EXTENSION_ID = "vindcom.ellmgate"
const API_PREFIX = "/api/v1"

const RecordedExchange = z.object({
  response: z.object({ status: z.number().int(), body: z.unknown().optional() }),
})

export type EngineReply = {
  readonly status: number
  readonly body?: unknown
  readonly events?: readonly unknown[]
}

export type ReceivedCall = {
  readonly method: string
  readonly path: string
  readonly body: unknown
  readonly headers: http.IncomingHttpHeaders
}

export type EngineRoute = (call: ReceivedCall) => EngineReply | undefined

export type EngineDouble = {
  readonly baseUrl: string
  received(): readonly ReceivedCall[]
  close(): Promise<void>
}

function contractUri(...segments: string[]): vscode.Uri {
  const extension = vscode.extensions.getExtension(EXTENSION_ID)
  if (!extension) throw new Error(`extension ${EXTENSION_ID} is not installed in the test host`)
  return vscode.Uri.joinPath(extension.extensionUri, "..", "..", "packages", "sdk", "contract", "v1", ...segments)
}

async function readJson(uri: vscode.Uri): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)))
}

export async function recordedReply(name: string): Promise<EngineReply> {
  const exchange = RecordedExchange.parse(await readJson(contractUri("exchanges", `${name}.json`)))
  return { status: exchange.response.status, body: exchange.response.body }
}

export async function recordedFixture(name: string): Promise<unknown> {
  return readJson(contractUri("fixtures", `${name}.json`))
}

export function apiPath(path: string): string {
  return `${API_PREFIX}${path}`
}

function parsedBody(raw: string): unknown {
  if (raw === "") return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function readCall(request: http.IncomingMessage): Promise<ReceivedCall> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("error", reject)
    request.on("end", () =>
      resolve({
        method: request.method ?? "GET",
        path: new URL(request.url ?? "/", "http://engine.double").pathname,
        body: parsedBody(Buffer.concat(chunks).toString("utf8")),
        headers: request.headers,
      }),
    )
  })
}

function eventFrames(events: readonly unknown[]): string {
  return events
    .map((frame) => {
      const name = z.object({ event: z.string() }).safeParse(frame)
      return `event: ${name.success ? name.data.event : "message"}\ndata: ${JSON.stringify(frame)}\n\n`
    })
    .join("")
}

function answer(response: http.ServerResponse, reply: EngineReply | undefined): void {
  if (!reply) {
    response.writeHead(404, { "content-type": "application/json" })
    response.end(JSON.stringify({ error: { code: "not_found", message: "Not found", status: 404 } }))
    return
  }
  if (reply.events) {
    response.writeHead(reply.status, { "content-type": "text/event-stream", "cache-control": "no-store" })
    response.write(eventFrames(reply.events))
    return
  }
  if (reply.body === undefined) {
    response.writeHead(reply.status)
    response.end()
    return
  }
  response.writeHead(reply.status, { "content-type": "application/json" })
  response.end(JSON.stringify(reply.body))
}

export async function startEngineDouble(route: EngineRoute): Promise<EngineDouble> {
  const calls: ReceivedCall[] = []
  const open = new Set<http.ServerResponse>()
  const server = http.createServer((request, response) => {
    open.add(response)
    response.on("close", () => open.delete(response))
    void readCall(request).then((call) => {
      calls.push(call)
      answer(response, route(call))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    received: () => [...calls],
    close: () =>
      new Promise<void>((resolve) => {
        open.forEach((response) => response.destroy())
        server.close(() => resolve())
      }),
  }
}
