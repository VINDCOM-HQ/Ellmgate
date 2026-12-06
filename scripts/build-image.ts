#!/usr/bin/env bun

import path from "node:path"
import { ProductVersion, readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"

export const VERSION_ARG = "ELLMGATE_VERSION"
export const VERSION_LABEL = "org.opencontainers.image.version"
export const LOCAL_BUILD = "local"
export const ENTERPRISE_ROOT = "ee"

const BUILD_ARG_NAME = /^[A-Z][A-Z0-9_]*$/

export type ImageRequest = {
  readonly dockerfile: string
  readonly context: string
  readonly tag?: string
  readonly buildArgs?: readonly string[]
}

export function imageVersion(line: string, stamped: string | undefined): string {
  const requested = stamped?.trim()
  if (!requested) return `${line}+${LOCAL_BUILD}`
  const parsed = ProductVersion.Version.safeParse(requested)
  if (!parsed.success) throw new Error(`${VERSION_ARG} ${JSON.stringify(requested)} is not a SemVer version`)
  const core = ProductVersion.parse(parsed.data).core.join(".")
  if (core !== line) {
    throw new Error(`${VERSION_ARG} ${parsed.data} is not on the release line ${line} from release/version.json`)
  }
  return parsed.data
}

export function imageName(dockerfile: string): string {
  const parts = dockerfile.split(/[\\/]/).filter((part) => part.length > 0 && part !== "." && part !== "Dockerfile")
  const last = parts[parts.length - 1]
  if (!last) throw new Error(`cannot name an image from ${dockerfile}`)
  const edition = parts[0] === ENTERPRISE_ROOT && !last.endsWith("-enterprise") ? "-enterprise" : ""
  return `ellmgate-${last}${edition}`
}

export function dockerTag(version: string): string {
  return version.replace(/\+/g, "_")
}

export function buildArguments(request: ImageRequest, version: string): readonly string[] {
  const tag = request.tag ?? `${imageName(request.dockerfile)}:${dockerTag(version)}`
  return [
    "build",
    "--file",
    request.dockerfile,
    "--build-arg",
    `${VERSION_ARG}=${version}`,
    ...(request.buildArgs ?? []).flatMap((arg) => ["--build-arg", arg]),
    "--tag",
    tag,
    request.context,
  ]
}

const USAGE =
  "usage: bun scripts/build-image.ts <Dockerfile> [--context <dir>] [--tag <name:tag>] [--build-arg NAME=value]..."

function optionValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1]
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value\n${USAGE}`)
  return value
}

export function parseBuildArg(value: string): string {
  const separator = value.indexOf("=")
  const name = separator === -1 ? value : value.slice(0, separator)
  if (separator === -1 || !BUILD_ARG_NAME.test(name)) {
    throw new Error(`--build-arg needs NAME=value with an upper-case NAME\n${USAGE}`)
  }
  if (name === VERSION_ARG) throw new Error(`${VERSION_ARG} comes from release/version.json or the environment`)
  return value
}

export function parseRequest(args: readonly string[]): ImageRequest {
  const step = (index: number, request: Partial<ImageRequest>): Partial<ImageRequest> => {
    const arg = args[index]
    if (arg === undefined) return request
    if (arg === "--context") return step(index + 2, { ...request, context: optionValue(args, index, arg) })
    if (arg === "--tag") return step(index + 2, { ...request, tag: optionValue(args, index, arg) })
    if (arg === "--build-arg") {
      const buildArg = parseBuildArg(optionValue(args, index, arg))
      return step(index + 2, { ...request, buildArgs: [...(request.buildArgs ?? []), buildArg] })
    }
    if (arg.startsWith("--") || request.dockerfile !== undefined) throw new Error(`unexpected ${arg}\n${USAGE}`)
    return step(index + 1, { ...request, dockerfile: arg })
  }
  const parsed = step(0, {})
  if (parsed.dockerfile === undefined) throw new Error(USAGE)
  return {
    dockerfile: parsed.dockerfile,
    context: parsed.context ?? ".",
    tag: parsed.tag,
    buildArgs: parsed.buildArgs ?? [],
  }
}

async function main(): Promise<void> {
  const request = parseRequest(process.argv.slice(2))
  const file = await readVersionFile()
  const version = imageVersion(file.product, process.env[VERSION_ARG])
  const args = buildArguments(request, version)
  process.stdout.write(`docker ${args.join(" ")}\n`)
  const child = Bun.spawn(["docker", ...args], { cwd: path.resolve(REPO_ROOT), stdout: "inherit", stderr: "inherit" })
  const code = await child.exited
  if (code !== 0) throw new Error(`docker build exited with ${code}`)
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
