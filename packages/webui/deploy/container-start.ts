import { spawn } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { posix } from "node:path"
import { WebuiCsp } from "../src/config/content-security-policy"
import { WebuiNginx } from "./nginx-conf"
import { WebuiRuntimeConfig } from "./runtime-config"

export namespace WebuiContainer {
  export const HEALTH_ARG = "health"
  export const NGINX_BINARY = "/usr/sbin/nginx"
  export const HEALTH_URL = `http://127.0.0.1:${WebuiNginx.LISTEN_PORT}/index.html`

  const HEALTH_TIMEOUT_MS = 3000
  const FORWARDED_SIGNALS = ["SIGTERM", "SIGINT", "SIGQUIT", "SIGHUP"] as const

  export interface Paths {
    readonly htmlRoot: string
    readonly runtimeDir: string
  }

  export const IMAGE_PATHS: Paths = { htmlRoot: WebuiNginx.HTML_ROOT, runtimeDir: WebuiNginx.RUNTIME_DIR }

  function configPath(paths: Paths): string {
    return posix.join(paths.runtimeDir, "nginx.conf")
  }

  export function prepare(env: WebuiCsp.BuildEnv, paths: Paths): void {
    WebuiRuntimeConfig.validate(env)
    const files = [
      [configPath(paths), WebuiNginx.render(env)],
      [posix.join(paths.runtimeDir, "runtime-config.js"), WebuiRuntimeConfig.script(WebuiRuntimeConfig.values(env))],
      [
        posix.join(paths.runtimeDir, "index.html"),
        WebuiCsp.withMetaPolicy(readFileSync(posix.join(paths.htmlRoot, "index.html"), "utf8"), env),
      ],
    ] as const
    for (const [path, content] of files) writeFileSync(path, content, { mode: 0o644 })
  }

  export function nginxArguments(paths: Paths): readonly string[] {
    return ["-c", configPath(paths), "-e", "/dev/stderr", "-g", "daemon off;"]
  }

  export async function healthy(url: string): Promise<boolean> {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), redirect: "manual" })
      return response.ok
    } catch {
      return false
    }
  }

  function refusal(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error)
    return `ellmgate-webui refused to start: ${message}\n`
  }

  async function serve(env: WebuiCsp.BuildEnv, paths: Paths): Promise<number> {
    try {
      prepare(env, paths)
    } catch (error) {
      process.stderr.write(refusal(error))
      return 1
    }
    const child = spawn(NGINX_BINARY, [...nginxArguments(paths)], { stdio: ["ignore", "inherit", "inherit"] })
    for (const signal of FORWARDED_SIGNALS) process.on(signal, () => child.kill(signal))
    return await new Promise<number>((resolve) => {
      child.on("error", (error) => {
        process.stderr.write(refusal(error))
        resolve(1)
      })
      child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    })
  }

  export async function main(args: readonly string[], env: WebuiCsp.BuildEnv): Promise<number> {
    if (args[0] === HEALTH_ARG) return (await healthy(HEALTH_URL)) ? 0 : 1
    return await serve(env, IMAGE_PATHS)
  }
}
