export type EndpointEnv = Readonly<Record<string, string | undefined>>

export type Endpoints = {
  readonly engineUrl: string
  readonly browserEngineUrl: string
  readonly browserEngineLabel: string
}

export function resolveEndpoints(env: EndpointEnv): Endpoints {
  const engineHost = env.PLAYWRIGHT_SERVER_HOST ?? "localhost"
  const enginePort = env.PLAYWRIGHT_SERVER_PORT ?? "4096"
  const webPort = env.PLAYWRIGHT_PORT ?? "3333"
  const proxyPrefix = env.PLAYWRIGHT_ENGINE_PROXY_PREFIX

  const engineUrl = `http://${engineHost}:${enginePort}`
  const browserEngineUrl = proxyPrefix ? `http://127.0.0.1:${webPort}${proxyPrefix}` : engineUrl
  const browserEngineLabel = browserEngineUrl.slice(browserEngineUrl.indexOf("//") + 2)

  return { engineUrl, browserEngineUrl, browserEngineLabel }
}

export function primaryModifier(platform: string): "Meta" | "Control" {
  return platform === "darwin" ? "Meta" : "Control"
}
