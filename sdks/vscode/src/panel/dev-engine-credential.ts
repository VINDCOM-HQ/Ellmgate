import { isIPv4 } from "node:net"
import { readServeCredential, serveCredentialStateDirectories } from "../../../../packages/sdk/js/src/serve-credential"

export namespace DevEngineCredential {
  export type BasicAuth = { username: string; password: string }

  export type Explicit = { username: string | undefined; password: string | undefined }

  export function baseUrl(
    raw: string,
    development = !(typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) &&
      process.env.ELLMGATE_ENV === "development" &&
      process.env.NODE_ENV !== "production",
  ): string {
    const authority = /^(https?):\/\/([^/?#]+)(?:\/|$)/i.exec(raw)
    const invalid = () =>
      new Error("The developer Engine address must use HTTPS or loopback HTTP without URL credentials.")
    if (!authority || /[\\\s?#]/.test(raw) || authority[2].includes("@")) throw invalid()

    let url: URL
    try {
      url = new URL(raw)
    } catch {
      throw invalid()
    }
    if (url.port === "0") throw invalid()
    if (url.protocol === "http:") {
      if (!development) throw invalid()
      const host = authority[2].toLowerCase().replace(/:[0-9]+$/, "")
      const loopback = host === "localhost" || host === "[::1]" || (host.startsWith("127.") && isIPv4(host))
      if (!loopback) throw invalid()
      if (url.hostname === "localhost") url.hostname = "127.0.0.1"
    }
    return url.href.replace(/\/+$/, "")
  }

  export function resolve(
    devServerUrl: string,
    explicit: Explicit,
    directories: readonly string[] = serveCredentialStateDirectories(process.env),
  ): BasicAuth | undefined {
    const url = baseUrl(devServerUrl)
    if (explicit.password) return { username: explicit.username ?? "ellmgate", password: explicit.password }
    const credential = readServeCredential(url, directories)
    return credential ? { username: credential.username, password: credential.password } : undefined
  }
}
