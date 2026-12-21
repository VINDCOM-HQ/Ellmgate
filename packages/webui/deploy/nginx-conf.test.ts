import { describe, expect, it } from "bun:test"
import { WebuiNginx } from "./nginx-conf"

const ENV = {
  ELLMGATE_ENV: "development",
  VITE_ELLMGATE_GATEWAY_URL: "https://gateway.corp.example",
  VITE_ELLMGATE_ADMIN_CONSOLE_URL: "https://console.corp.example",
}

function locationBlock(conf: string, match: string): string {
  const start = conf.indexOf(`location ${match} {`)
  expect(start).toBeGreaterThan(-1)
  return conf.slice(start, conf.indexOf("    }", start))
}

const LOCATIONS = [
  "= /index.html",
  "= /runtime-config.js",
  "/",
  "~* \\.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$",
]

describe("WebuiNginx.render", () => {
  const conf = WebuiNginx.render(ENV)

  it.each(LOCATIONS)("sends every security header from location %p", (match) => {
    const block = locationBlock(conf, match)
    expect(block).toContain('add_header X-Frame-Options "DENY" always;')
    expect(block).toContain('add_header X-Content-Type-Options "nosniff" always;')
    expect(block).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;')
    expect(block).toContain("add_header Permissions-Policy")
    expect(block).toContain("add_header Content-Security-Policy")
    expect(block).toContain("frame-ancestors 'none'")
    expect(block).toContain("add_header Strict-Transport-Security $ellmgate_hsts always;")
  })

  it("never caches index.html and keeps hashed assets immutable", () => {
    expect(locationBlock(conf, "= /index.html")).toContain('add_header Cache-Control "no-cache" always;')
    expect(locationBlock(conf, "/")).toContain('add_header Cache-Control "no-cache" always;')
    expect(locationBlock(conf, LOCATIONS[3] ?? "")).toContain('add_header Cache-Control "public, immutable" always;')
  })

  it("keeps the SPA fallback and hides the server version", () => {
    expect(locationBlock(conf, "/")).toContain("try_files $uri $uri/ /index.html;")
    expect(conf).toContain("server_tokens off;")
    expect(conf).toContain("listen 8080;")
  })

  it("allows connections only to the configured origins, with no bare scheme", () => {
    const csp = /Content-Security-Policy "([^"]+)"/.exec(conf)?.[1] ?? ""
    const connect = csp.split("; ").find((part) => part.startsWith("connect-src ")) ?? ""
    expect(connect).toBe("connect-src 'self' https://gateway.corp.example https://console.corp.example")
    expect(connect).not.toMatch(/\s(https?|wss?):(\s|$)/)
  })

  it("sends HSTS only for requests the TLS proxy marks as https by default", () => {
    expect(conf).toContain("map $http_x_forwarded_proto $ellmgate_hsts {")
    expect(conf).toContain('    default "";')
    expect(conf).toContain(`    https "${WebuiNginx.HSTS_VALUE}";`)
  })

  it("sends HSTS on every response in always mode", () => {
    const always = WebuiNginx.render({ ...ENV, ELLMGATE_WEBUI_HSTS: "always" })
    expect(always).toContain(`add_header Strict-Transport-Security "${WebuiNginx.HSTS_VALUE}" always;`)
    expect(always).not.toContain("map $http_x_forwarded_proto")
  })

  it("sends no HSTS in off mode", () => {
    const off = WebuiNginx.render({ ...ENV, ELLMGATE_WEBUI_HSTS: "off" })
    expect(off).not.toContain("Strict-Transport-Security")
  })

  it("refuses an unknown HSTS mode", () => {
    expect(() => WebuiNginx.render({ ...ENV, ELLMGATE_WEBUI_HSTS: "yes" })).toThrow(WebuiNginx.InvalidHstsMode)
  })

  it("is a complete configuration for a non-root nginx that logs to the container streams", () => {
    expect(conf.startsWith("worker_processes auto;")).toBe(true)
    expect(conf).not.toMatch(/^user\s/m)
    expect(conf).toContain("pid /run/nginx.pid;")
    expect(conf).toContain("error_log /dev/stderr notice;")
    expect(conf).toContain("access_log /dev/stdout;")
    expect(conf).toContain("include /etc/nginx/mime.types;")
    expect(conf).toContain("client_body_temp_path /var/lib/nginx/tmp/client_body;")
    expect(conf).toContain("events {")
    expect(conf).toContain("http {")
  })

  it("serves the app bundle from the image and the rendered files from the runtime directory", () => {
    expect(conf).toContain(`root ${WebuiNginx.HTML_ROOT};`)
    expect(locationBlock(conf, "= /index.html")).toContain(`root ${WebuiNginx.RUNTIME_DIR};`)
    expect(locationBlock(conf, "= /runtime-config.js")).toContain(`root ${WebuiNginx.RUNTIME_DIR};`)
    expect(locationBlock(conf, "= /runtime-config.js")).toContain('add_header Cache-Control "no-store" always;')
  })

  it("refuses to render without a gateway URL", () => {
    expect(() => WebuiNginx.render({})).toThrow(WebuiNginx.GatewayUrlRequired)
  })

  it("never puts a double quote inside a header value", () => {
    for (const line of conf.split("\n").filter((l) => l.includes("add_header"))) {
      const quoted = line.match(/"/g) ?? []
      expect(quoted.length % 2).toBe(0)
      expect(quoted.length).toBeLessThanOrEqual(2)
    }
  })
})
