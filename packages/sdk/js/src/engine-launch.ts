export const ENGINE_USERNAME = "ellmgate"
export const ENGINE_USERNAME_ENV = "ELLMGATE_SERVER_USERNAME"
export const ENGINE_PASSWORD_ENV = "ELLMGATE_SERVER_PASSWORD"
export const ENGINE_PASSWORD_BYTES = 24
export const ENGINE_LOOPBACK_HOST = "127.0.0.1"
export const ENGINE_UNIX_ANNOUNCE_PREFIX = "ellmgate engine listening on unix:"

const TCP_ANNOUNCE = /^ellmgate engine listening on http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/
const MAX_PORT = 65_535

export function engineTcpArguments(port = 0): string[] {
  return ["serve", "--hostname", ENGINE_LOOPBACK_HOST, "--port", String(port)]
}

export function engineListeningPort(line: string): number | undefined {
  const match = TCP_ANNOUNCE.exec(line.replace(/\r$/, ""))
  if (!match) return undefined
  const port = Number(match[1])
  return port >= 1 && port <= MAX_PORT ? port : undefined
}

export function engineLoopbackUrl(port: number): string {
  return `http://${ENGINE_LOOPBACK_HOST}:${port}`
}

export function engineLaunchEnv(password: string): Record<string, string> {
  return { [ENGINE_USERNAME_ENV]: ENGINE_USERNAME, [ENGINE_PASSWORD_ENV]: password }
}
