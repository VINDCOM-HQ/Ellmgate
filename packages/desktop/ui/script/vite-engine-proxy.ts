import type { ProxyOptions } from "vite"

export const ENGINE_PROXY_PREFIX = "/__engine"

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"])
const LOOPBACK_HOST_HEADER = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

export function isLoopbackHostHeader(host: string | undefined): boolean {
  return LOOPBACK_HOST_HEADER.test(host ?? "")
}

export function stripEnginePrefix(path: string): string {
  if (!path.startsWith(`${ENGINE_PROXY_PREFIX}/`)) return path
  return `/${path.slice(ENGINE_PROXY_PREFIX.length).replace(/^\/+/, "")}`
}

function parseTarget(target: string): URL {
  try {
    return new URL(target)
  } catch {
    throw new Error("ELLMGATE_ENGINE_PROXY_TARGET is not a valid URL")
  }
}

export function engineProxy(
  target: string | undefined,
  authorization?: string,
): Record<string, ProxyOptions> | undefined {
  if (!target) return undefined
  const url = parseTarget(target)
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error("ELLMGATE_ENGINE_PROXY_TARGET must point at a loopback engine")
  }
  return {
    [`${ENGINE_PROXY_PREFIX}/`]: {
      target: url.origin,
      changeOrigin: false,
      ws: true,
      rewrite: stripEnginePrefix,
      ...(authorization ? { headers: { Authorization: authorization } } : {}),
      configure(proxy) {
        proxy.on("proxyReqWs", (proxyReq, request, socket) => {
          if (isLoopbackHostHeader(request.headers.host)) return
          proxyReq.destroy()
          socket.destroy()
        })
      },
    },
  }
}

export type EngineDevServer = {
  host: string
  allowedHosts: string[]
  proxy: Record<string, ProxyOptions>
}

export function engineDevServer(target: string | undefined, authorization?: string): EngineDevServer | undefined {
  const proxy = engineProxy(target, authorization)
  if (!proxy) return undefined
  return { host: "127.0.0.1", allowedHosts: ["localhost", "127.0.0.1"], proxy }
}
