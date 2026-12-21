import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { mkdir, readdir, realpath } from "node:fs/promises"
import { createPreviewScratch } from "./preview-scratch.test-fixture"
import { dirname, isAbsolute, join } from "node:path"
import assert from "node:assert/strict"

const [executable, proxyExecutable, scratch] = process.argv.slice(2)
if (!executable || !proxyExecutable || !scratch || ![executable, proxyExecutable, scratch].every(isAbsolute)) {
  throw new Error("Supply absolute paths for the Chromium launcher, netproxy, and scratch directory.")
}

type Reply =
  | { kind: "ready"; version: number }
  | { kind: "frame"; sequence: number; png: string }
  | { kind: "details"; details: { title: string; origin: string; text: string } }
  | { kind: "unchanged" | "ok" | "unavailable" }

let blockedRequests = 0
const blocked = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch() {
    blockedRequests += 1
    return new Response("Forbidden preview origin")
  },
})

const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    const path = new URL(request.url).pathname
    if (path === "/live") {
      if (server.upgrade(request)) return
      return new Response("Expected a WebSocket", { status: 426 })
    }
    if (path === "/redirect") return Response.redirect(new URL("/redirected-resource", blocked.url))
    const blockedOrigin = blocked.url.origin
    const html = `<!doctype html>
      <meta charset="utf-8">
      <title>Chromium preview fixture</title>
      <button style="position:absolute;top:16px;left:16px;height:44px;width:130px"
        onclick="document.title='Clicked inside preview'">Test click</button>
      <input aria-label="Text fixture" style="position:absolute;top:72px;left:16px"
        onfocus="document.title='Text fixture focused'" oninput="document.title=this.value">
      <img src="/redirect" width="1" height="1" alt="">
      <span id="local-socket" style="position:absolute;left:16px;top:120px"></span>
      <iframe src="${blockedOrigin}/frame" hidden></iframe>
      <script>
        const local = new WebSocket(location.origin.replace("http:", "ws:") + "/live");
        local.onmessage = (event) => { document.querySelector("#local-socket").textContent = event.data; };
        fetch("${blockedOrigin}/fetch").catch(() => {});
        new WebSocket("${blockedOrigin.replace("http:", "ws:")}/socket").onerror = () => {};
      </script>`
    return new Response(html, { headers: { "Content-Type": "text/html" } })
  },
  websocket: {
    open(socket) { socket.send("Local socket ready") },
    message() {},
  },
})

const scratchRoot = await realpath(scratch)
const scratchDir = createPreviewScratch(scratchRoot)
const directory = join(scratchDir.path, "probe")
await mkdir(directory)
const profile = join(directory, "browser")
await mkdir(profile)
const proxy = Bun.spawn([
  proxyExecutable, "--http-listen", "127.0.0.1:0", "--socks-listen", "127.0.0.1:0",
  "--preview-loopback", site.url.host, "--parent-pid", String(process.pid),
  "--log-file", join(directory, "proxy.jsonl"), "--log-level", "error",
], {
  stdin: "ignore",
  stdout: "ignore",
  stderr: "pipe",
  env: { ...process.env, ELLMGATE_ENV: "development", NODE_ENV: "test" },
})
const announcements = createInterface({ input: Readable.fromWeb(proxy.stderr) })[Symbol.asyncIterator]()
const proxyWatch = setTimeout(() => proxy.kill(), 6000)
const announcement = await announcements.next()
clearTimeout(proxyWatch)
assert(!announcement.done, "Netproxy stopped before announcing its listener")
const endpoint = new URL("http://" + JSON.parse(announcement.value).http)
assert.equal(endpoint.hostname, "127.0.0.1")

const child = Bun.spawn([executable], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: "ignore",
  env: {
    ...process.env,
    ...(process.platform === "linux" ? { LD_LIBRARY_PATH: dirname(executable), LD_PRELOAD: "$ORIGIN/libcef.so" } : {}),
    ELLMGATE_CHROMIUM_PREVIEW: "1",
    ELLMGATE_CHROMIUM_PROBE_DIR: directory,
    ELLMGATE_CHROMIUM_PROFILE_DIR: profile,
    TMP: profile,
    TEMP: profile,
    TMPDIR: profile,
  },
})

const lines = createInterface({ input: Readable.fromWeb(child.stdout) })[Symbol.asyncIterator]()
let phase = "startup"
const response = async () => {
  const result = await lines.next()
  assert(!result.done, "Chromium stopped responding during " + phase)
  return JSON.parse(result.value) as Reply
}
const send = (request: object) => {
  child.stdin.write(JSON.stringify(request) + "\n")
  child.stdin.flush()
}
const call = async (request: object) => {
  send(request)
  return response()
}
const until = async <T extends Reply>(
  step: string,
  run: () => Promise<Reply>,
  check: (reply: Reply) => reply is T,
): Promise<T> => {
  phase = step
  const deadline = Date.now() + 12_000
  for (;;) {
    const reply = await run()
    if (check(reply)) return reply
    assert(Date.now() < deadline, `Chromium did not reach ${step}. Last response ${JSON.stringify(reply).slice(0, 400)}`)
    await Bun.sleep(45)
  }
}
const bounds = (png: string) => {
  const data = Buffer.from(png, "base64")
  assert.equal(data.toString("hex", 0, 8), "89504e470d0a1a0a")
  return [data.readUInt32BE(16), data.readUInt32BE(20)]
}
const inspect = () => call({ kind: "inspect" })
const titleIs = (title: string) => (reply: Reply): reply is Extract<Reply, { kind: "details" }> =>
  reply.kind === "details" && reply.details.title === title
const watch = setTimeout(() => child.kill(), 60_000)

try {
  assert.deepEqual(await call({
    version: 1,
    address: site.url.href,
    protected: [blocked.url.origin],
    proxy_port: Number(endpoint.port),
    viewport: { width: 640, height: 400 },
  }), { kind: "ready", version: 1 })
  const initial = await until("loaded fixture details", inspect, titleIs("Chromium preview fixture"))
  assert.equal(initial.details.origin, site.url.origin)
  await until("approved development WebSocket", inspect, (reply): reply is Extract<Reply, { kind: "details" }> =>
    reply.kind === "details" && reply.details.text.includes("Local socket ready"))
  const frame = await until("initial frame", () => call({ kind: "frame", since: 0 }), (reply) => reply.kind === "frame")
  assert.deepEqual(bounds(frame.png), [640, 400])
  assert.deepEqual(await call({ kind: "input", input: { kind: "focus", focused: true } }), { kind: "ok" })

  for (const down of [true, false]) {
    const input = { kind: "button", x: 620, y: 800, button: 0, down, clicks: 1, modifiers: down ? 16 : 0 }
    assert.deepEqual(await call({ kind: "input", input }), { kind: "ok" })
  }
  await until("pointer click", inspect, titleIs("Clicked inside preview"))
  for (const down of [true, false]) {
    await call({ kind: "input", input: { kind: "button", x: 650, y: 2000, button: 0, down, clicks: 1, modifiers: down ? 16 : 0 } })
  }
  await until("input focus", inspect, titleIs("Text fixture focused"))
  assert.deepEqual(await call({ kind: "input", input: { kind: "text", text: "Ellmgate ✓" } }), { kind: "ok" })
  await until("text entry", inspect, titleIs("Ellmgate ✓"))

  assert.deepEqual(await call({ kind: "resize", viewport: { width: 0, height: 0 } }), { kind: "ok" })
  assert.deepEqual(await call({ kind: "capture" }), { kind: "unavailable" })
  assert.deepEqual(await call({ kind: "inspect" }), { kind: "unavailable" })
  assert.deepEqual(await call({ kind: "resize", viewport: { width: 512, height: 360 } }), { kind: "ok" })
  const resized = await until("resized frame", () => call({ kind: "capture" }), (reply) => reply.kind === "frame")
  assert.deepEqual(bounds(resized.png), [512, 360])
  assert.equal(blockedRequests, 0, "Protected origin received a request")
  if (process.env.ELLMGATE_CHROMIUM_TEST_DEVTOOLS === "1") {
    phase = "DevTools window"
    assert.deepEqual(await call({ kind: "dev_tools" }), { kind: "ok" })
  }

  send({ kind: "close" })
  child.stdin.end()
  assert.equal(await child.exited, 0)
  assert.equal((await readdir(directory)).some((entry) => !["browser", "proxy.jsonl"].includes(entry)), false)
  process.stdout.write("Native Chromium preview passed render, input, isolation, resize, capture, inspect, and shutdown checks.\n")
} finally {
  clearTimeout(watch)
  site.stop(true)
  blocked.stop(true)
  if (child.exitCode === null) child.kill()
  await child.exited
  if (proxy.exitCode === null) proxy.kill()
  await proxy.exited
  scratchDir.remove()
}
