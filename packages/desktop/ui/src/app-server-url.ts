export type ServerUrlEnv = {
  explicitUrl?: string
  proxyPrefix?: string
  host?: string
  port?: string
}

export type ServerUrlSources = {
  requested?: string
  origin: string
  env: ServerUrlEnv
}

const DEV_HOST = "localhost"
const DEV_PORT = "4096"

export function pickServerUrl(sources: ServerUrlSources): string {
  const { env } = sources
  const chosen = [sources.requested, env.explicitUrl].find((candidate) => !!candidate)
  if (chosen) return chosen
  if (env.proxyPrefix) return `${sources.origin}${env.proxyPrefix}`
  return `http://${env.host ?? DEV_HOST}:${env.port ?? DEV_PORT}`
}

export function readServerUrlEnv(): ServerUrlEnv {
  const vars = import.meta.env
  return {
    explicitUrl: vars.VITE_ELLMGATE_SERVER_URL as string | undefined,
    proxyPrefix: vars.VITE_ELLMGATE_ENGINE_PROXY_PREFIX as string | undefined,
    host: vars.VITE_ELLMGATE_SERVER_HOST as string | undefined,
    port: vars.VITE_ELLMGATE_SERVER_PORT as string | undefined,
  }
}
