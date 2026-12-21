import { afterAll, describe, expect, it } from "bun:test"
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { WebuiNginx } from "./nginx-conf"
import { WebuiContainer } from "./container-start"

const ENV = {
  VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example",
  VITE_ELLMGATE_ADMIN_CONSOLE_URL: "https://console.corp.example",
  ELLMGATE_WEBUI_TLS_CERT_FILE: "/run/ellmgate/webui/chain.pem",
  ELLMGATE_WEBUI_TLS_KEY_FILE: "/run/ellmgate/webui/key.pem",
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
  it.each([undefined, "production", "test", "invalid"])(
    "requires native TLS outside explicit development: %s",
    (mode) => {
      expect(() =>
        WebuiNginx.render({
          VITE_ELLMGATE_GATEWAY_URL: ENV.VITE_ELLMGATE_GATEWAY_URL,
          ELLMGATE_ENV: mode,
        }),
      ).toThrow("TLS")
    },
  )

  it("allows a plaintext listener only in explicit development with no production veto", () => {
    const env = { VITE_ELLMGATE_GATEWAY_URL: ENV.VITE_ELLMGATE_GATEWAY_URL, ELLMGATE_ENV: "development" }
    expect(WebuiNginx.render(env)).toContain("listen 8080;")
    expect(() => WebuiNginx.render({ ...env, NODE_ENV: "production" })).toThrow("TLS")
  })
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

  it("renders one TLS-only listener with both PEM paths and no plaintext listener", () => {
    const config = WebuiNginx.render({
      ...ENV,
      ELLMGATE_WEBUI_TLS_CERT_FILE: "/run/ellmgate/webui/chain.pem",
      ELLMGATE_WEBUI_TLS_KEY_FILE: "/run/ellmgate/webui/key.pem",
    })
    expect(config).toContain("listen 8080 ssl;")
    expect(config).not.toContain("listen 8080;")
    expect(config).toContain("ssl_certificate /run/ellmgate/webui/chain.pem;")
    expect(config).toContain("ssl_certificate_key /run/ellmgate/webui/key.pem;")
    expect(config).toContain("ssl_protocols TLSv1.2 TLSv1.3;")
  })

  it.each([
    [WebuiNginx.TLS_CERT_SETTING, "/run/cert.pem"],
    [WebuiNginx.TLS_HEALTH_NAME_SETTING, "webui"],
    [WebuiNginx.TLS_HEALTH_CA_SETTING, "/run/ca.pem"],
  ])("refuses %s alone before writing the runtime files", (setting, value) => {
    const paths = layout("partial-tls")
    expect(() =>
      WebuiContainer.prepare({ VITE_ELLMGATE_GATEWAY_URL: ENV.VITE_ELLMGATE_GATEWAY_URL, [setting]: value }, paths),
    ).toThrow("must both be absolute PEM file paths")
    expect(existsSync(join(paths.runtimeDir, "nginx.conf"))).toBe(false)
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
