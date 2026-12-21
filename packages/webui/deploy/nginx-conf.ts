import { WebuiCsp } from "../src/config/content-security-policy"
import { developmentTransport } from "@vindcom/platform-core/http/transport-policy"

export namespace WebuiNginx {
  export const HSTS_SETTING = "ELLMGATE_WEBUI_HSTS"
  export const TLS_CERT_SETTING = "ELLMGATE_WEBUI_TLS_CERT_FILE"
  export const TLS_KEY_SETTING = "ELLMGATE_WEBUI_TLS_KEY_FILE"
  export const TLS_HEALTH_NAME_SETTING = "ELLMGATE_WEBUI_TLS_HEALTH_SERVER_NAME"
  export const TLS_HEALTH_CA_SETTING = "ELLMGATE_WEBUI_TLS_HEALTH_CA_FILE"
  export const HSTS_VALUE = "max-age=63072000"
  export const PERMISSIONS_POLICY = "camera=(), geolocation=(), microphone=(self), display-capture=()"
  export const REFERRER_POLICY = "strict-origin-when-cross-origin"
  export const HTML_ROOT = "/usr/share/ellmgate-webui/html"
  export const RUNTIME_DIR = "/var/lib/ellmgate-webui"
  export const LISTEN_PORT = 8080

  const TEMP_DIR = "/var/lib/nginx/tmp"

  export type HstsMode = "auto" | "always" | "off"

  type TlsFiles = { readonly certificate: string; readonly key: string }

  const HSTS_MODES: readonly HstsMode[] = ["auto", "always", "off"]

  export class InvalidHstsMode extends Error {
    constructor() {
      super(`${HSTS_SETTING} must be one of ${HSTS_MODES.join(", ")}`)
      this.name = "WebuiNginxInvalidHstsMode"
    }
  }

  export class GatewayUrlRequired extends Error {
    constructor() {
      super("VITE_ELLMGATE_GATEWAY_URL must be set in the WebUI container's environment")
      this.name = "WebuiNginxGatewayUrlRequired"
    }
  }

  function isHstsMode(raw: string): raw is HstsMode {
    return HSTS_MODES.some((mode) => mode === raw)
  }

  export function hstsMode(env: WebuiCsp.BuildEnv): HstsMode {
    const raw = (env[HSTS_SETTING] ?? "").trim().toLowerCase() || "auto"
    if (!isHstsMode(raw)) throw new InvalidHstsMode()
    return raw
  }

  export function tlsFiles(env: WebuiCsp.BuildEnv): TlsFiles | undefined {
    const certificate = env[TLS_CERT_SETTING] ?? ""
    const key = env[TLS_KEY_SETTING] ?? ""
    if (!certificate && !key && !env[TLS_HEALTH_NAME_SETTING] && !env[TLS_HEALTH_CA_SETTING]) {
      if (!developmentTransport(env)) throw new Error("WebUI requires native TLS outside explicit development.")
      return undefined
    }
    const absolutePath = /^\/[a-zA-Z0-9._/-]+$/
    if (!absolutePath.test(certificate) || !absolutePath.test(key)) {
      throw new Error(`${TLS_CERT_SETTING} and ${TLS_KEY_SETTING} must both be absolute PEM file paths`)
    }
    return { certificate, key }
  }

  function hstsHeaderValue(mode: HstsMode): string | null {
    if (mode === "off") return null
    return mode === "always" ? `"${HSTS_VALUE}"` : "$ellmgate_hsts"
  }

  function hstsMap(mode: HstsMode): readonly string[] {
    if (mode !== "auto") return []
    return ["map $http_x_forwarded_proto $ellmgate_hsts {", '    default "";', `    https "${HSTS_VALUE}";`, "}"]
  }

  function securityHeaders(env: WebuiCsp.BuildEnv, mode: HstsMode): readonly string[] {
    const hsts = hstsHeaderValue(mode)
    return [
      `add_header Content-Security-Policy "${WebuiCsp.policy(env, "header")}" always;`,
      'add_header X-Frame-Options "DENY" always;',
      'add_header X-Content-Type-Options "nosniff" always;',
      `add_header Referrer-Policy "${REFERRER_POLICY}" always;`,
      `add_header Permissions-Policy "${PERMISSIONS_POLICY}" always;`,
      ...(hsts ? [`add_header Strict-Transport-Security ${hsts} always;`] : []),
    ]
  }

  function location(match: string, body: readonly string[]): readonly string[] {
    return [`location ${match} {`, ...body.map((line) => `    ${line}`), "}"]
  }

  function indent(lines: readonly string[], depth: number): readonly string[] {
    const pad = "    ".repeat(depth)
    return lines.map((line) => (line ? `${pad}${line}` : line))
  }

  function server(headers: readonly string[], tls: TlsFiles | undefined): readonly string[] {
    const listener = tls
      ? [
          `listen ${LISTEN_PORT} ssl;`,
          `ssl_certificate ${tls.certificate};`,
          `ssl_certificate_key ${tls.key};`,
          "ssl_protocols TLSv1.2 TLSv1.3;",
        ]
      : [`listen ${LISTEN_PORT};`]
    return [
      "server {",
      ...indent(
        [
          ...listener,
          `root ${HTML_ROOT};`,
          "index index.html;",
          ...location("= /index.html", [
            `root ${RUNTIME_DIR};`,
            ...headers,
            'add_header Cache-Control "no-cache" always;',
          ]),
          ...location("= /runtime-config.js", [
            `root ${RUNTIME_DIR};`,
            ...headers,
            'add_header Cache-Control "no-store" always;',
          ]),
          ...location("/", [
            "try_files $uri $uri/ /index.html;",
            ...headers,
            'add_header Cache-Control "no-cache" always;',
          ]),
          ...location("~* \\.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$", [
            "expires 1y;",
            ...headers,
            'add_header Cache-Control "public, immutable" always;',
          ]),
          "gzip on;",
          "gzip_types text/plain text/css application/json application/javascript text/xml application/xml text/javascript image/svg+xml;",
        ],
        1,
      ),
      "}",
    ]
  }

  export function render(env: WebuiCsp.BuildEnv): string {
    if (!(env.VITE_ELLMGATE_GATEWAY_URL ?? "").trim()) throw new GatewayUrlRequired()
    const tls = tlsFiles(env)
    const configuredMode = hstsMode(env)
    const mode = tls && configuredMode === "auto" ? "always" : configuredMode
    const headers = securityHeaders(env, mode)
    const http = [
      "include /etc/nginx/mime.types;",
      "default_type application/octet-stream;",
      "access_log /dev/stdout;",
      `client_body_temp_path ${TEMP_DIR}/client_body;`,
      `proxy_temp_path ${TEMP_DIR}/proxy;`,
      `fastcgi_temp_path ${TEMP_DIR}/fastcgi;`,
      `uwsgi_temp_path ${TEMP_DIR}/uwsgi;`,
      `scgi_temp_path ${TEMP_DIR}/scgi;`,
      "sendfile on;",
      "keepalive_timeout 65;",
      "server_tokens off;",
      ...hstsMap(mode),
      ...server(headers, tls),
    ]
    const lines = [
      "worker_processes auto;",
      "pid /run/nginx.pid;",
      "error_log /dev/stderr notice;",
      "events {",
      "    worker_connections 1024;",
      "}",
      "http {",
      ...indent(http, 1),
      "}",
      "",
    ]
    return lines.join("\n")
  }
}
