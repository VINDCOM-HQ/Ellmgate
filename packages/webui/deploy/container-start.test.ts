import { afterAll, describe, expect, it } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { WebuiNginx } from "./nginx-conf"
import { WebuiContainer } from "./container-start"

const ENV = {
  VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example",
  VITE_ELLMGATE_ADMIN_CONSOLE_URL: "https://console.corp.example",
}

const INDEX_FIXTURE = join(import.meta.dir, "..", "test", "fixtures", "container-index.html")

const scratch = createScratchDirSync("webui-container-start-")
afterAll(() => removeScratchDirSync(scratch))

function layout(label: string): WebuiContainer.Paths {
  const root = join(scratch.path, label)
  const html = join(root, "html")
  const runtime = join(root, "runtime")
  mkdirSync(html, { recursive: true })
  mkdirSync(runtime, { recursive: true })
  copyFileSync(INDEX_FIXTURE, join(html, "index.html"))
  return { htmlRoot: html, runtimeDir: runtime }
}

describe("WebuiContainer.prepare", () => {
  it("writes the nginx config, the runtime config and index.html with the policy for this environment", () => {
    const paths = layout("complete")
    WebuiContainer.prepare(ENV, paths)
    const conf = readFileSync(join(paths.runtimeDir, "nginx.conf"), "utf8")
    expect(conf).toContain("connect-src 'self' https://gateway.corp.example https://console.corp.example")
    const script = readFileSync(join(paths.runtimeDir, "runtime-config.js"), "utf8")
    expect(script).toContain("https://gateway.corp.example")
    const index = readFileSync(join(paths.runtimeDir, "index.html"), "utf8")
    expect(index).toContain("connect-src 'self' https://gateway.corp.example https://console.corp.example")
    expect(index).toContain('src="/runtime-config.js"')
    expect(readFileSync(join(paths.htmlRoot, "index.html"), "utf8")).toBe(readFileSync(INDEX_FIXTURE, "utf8"))
  })

  it("refuses to start without a gateway URL and writes nothing", () => {
    const paths = layout("missing")
    expect(() => WebuiContainer.prepare({}, paths)).toThrow(WebuiNginx.GatewayUrlRequired)
    expect(existsSync(join(paths.runtimeDir, "nginx.conf"))).toBe(false)
    expect(existsSync(join(paths.runtimeDir, "runtime-config.js"))).toBe(false)
    expect(existsSync(join(paths.runtimeDir, "index.html"))).toBe(false)
  })
})

describe("WebuiContainer.nginxArguments", () => {
  it("starts nginx in the foreground on the rendered config", () => {
    expect(WebuiContainer.nginxArguments({ htmlRoot: "/h", runtimeDir: "/r" })).toEqual([
      "-c",
      "/r/nginx.conf",
      "-e",
      "/dev/stderr",
      "-g",
      "daemon off;",
    ])
  })
})

describe("WebuiContainer.healthy", () => {
  it("is healthy when the WebUI answers 200 and unhealthy otherwise", async () => {
    const ok = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") })
    const failing = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("no", { status: 503 }) })
    try {
      expect(await WebuiContainer.healthy(`http://127.0.0.1:${ok.port}/`)).toBe(true)
      expect(await WebuiContainer.healthy(`http://127.0.0.1:${failing.port}/`)).toBe(false)
    } finally {
      await ok.stop(true)
      await failing.stop(true)
    }
  })

  it("is unhealthy when nothing listens", async () => {
    const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") })
    const url = `http://127.0.0.1:${closed.port}/`
    await closed.stop(true)
    expect(await WebuiContainer.healthy(url)).toBe(false)
  })
})
