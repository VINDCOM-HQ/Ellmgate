import { writeSync } from "node:fs"
import { createFakeEngine } from "../testing/fake-engine.js"

const args = process.argv.slice(2)
const mode = process.env.FAKE_ENGINE_MODE ?? "ready"
const portIndex = args.indexOf("--port")
const hostIndex = args.indexOf("--hostname")
const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 4096
const hostname = hostIndex >= 0 ? (args[hostIndex + 1] ?? "127.0.0.1") : "127.0.0.1"

const expectedAuthorization = `Basic ${Buffer.from(
  `${process.env.ELLMGATE_SERVER_USERNAME}:${process.env.ELLMGATE_SERVER_PASSWORD}`,
).toString("base64")}`

function unauthorized(): Response {
  return Response.json(
    { error: { code: "unauthorized", message: "Unauthorized", status: 401 } },
    { status: 401, headers: { "x-ellmgate-error-code": "unauthorized" } },
  )
}

if (mode === "exit") {
  process.stderr.write("engine refused to start\n")
  process.exit(3)
}

if (mode === "silent") {
  setInterval(() => {}, 1000)
} else {
  const engine = createFakeEngine()
  const server = Bun.serve({
    hostname,
    port,
    fetch(request) {
      if (request.headers.get("authorization") !== expectedAuthorization) return unauthorized()
      if (mode === "flood") writeSync(1, Buffer.alloc(2 * 1024 * 1024, "x"))
      const url = new URL(request.url)
      if (url.pathname === "/launch") return Response.json({ args, username: process.env.ELLMGATE_SERVER_USERNAME })
      return engine.handle(request)
    },
  })
  process.stdout.write("2026-10-17T00:00:00Z INFO engine starting\n")
  process.stdout.write(`ellmgate engine listening on http://${hostname}:${server.port}\n`)
}
