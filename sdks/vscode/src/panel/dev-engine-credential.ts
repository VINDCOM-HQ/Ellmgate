import { readServeCredential, serveCredentialStateDirectories } from "../../../../packages/sdk/js/src/serve-credential"

export namespace DevEngineCredential {
  export type BasicAuth = { username: string; password: string }

  export type Explicit = { username: string | undefined; password: string | undefined }

  export function resolve(
    devServerUrl: string,
    explicit: Explicit,
    directories: readonly string[] = serveCredentialStateDirectories(process.env),
  ): BasicAuth | undefined {
    if (explicit.password) return { username: explicit.username ?? "ellmgate", password: explicit.password }
    const credential = readServeCredential(devServerUrl, directories)
    return credential ? { username: credential.username, password: credential.password } : undefined
  }
}
