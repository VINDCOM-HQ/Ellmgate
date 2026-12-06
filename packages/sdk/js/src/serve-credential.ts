import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { z } from "zod"

export const SERVE_CREDENTIAL_FILE = "serve-credential.json"

const MAX_CREDENTIAL_BYTES = 4096

const ServeCredentialSchema = z
  .object({
    url: z.string().url().max(512),
    username: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^:\s]+$/),
    password: z
      .string()
      .min(32)
      .max(512)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict()

export type ServeCredential = z.infer<typeof ServeCredentialSchema>

type Env = Record<string, string | undefined>

function nonEmpty(value: string | undefined): string | undefined {
  return value && value.length > 0 ? value : undefined
}

function relativeUserRoot(platform: NodeJS.Platform): readonly string[] {
  if (platform === "darwin") return ["Library", "Application Support", "ellmgate"]
  if (platform === "win32") return ["AppData", "Local", "Ellmgate"]
  return [".local", "share", "ellmgate"]
}

function stateUnderHome(home: string, platform: NodeJS.Platform): string {
  const join = platform === "win32" ? path.win32.join : path.posix.join
  return join(home, ...relativeUserRoot(platform), "state")
}

function windowsLocalAppDataState(env: Env, platform: NodeJS.Platform): string | undefined {
  const localAppData = platform === "win32" ? nonEmpty(env.LOCALAPPDATA) : undefined
  return localAppData ? path.win32.join(localAppData, "Ellmgate", "state") : undefined
}

export type ServeCredentialSearch = {
  readonly testHome?: string
}

export function serveCredentialStateDirectories(
  env: Env = process.env,
  homedir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  search: ServeCredentialSearch = {},
): string[] {
  const testHome = nonEmpty(search.testHome)
  const accountHome = nonEmpty(homedir)
  const candidates = [
    testHome ? stateUnderHome(testHome, platform) : undefined,
    windowsLocalAppDataState(env, platform),
    accountHome ? stateUnderHome(accountHome, platform) : undefined,
  ]
  return [...new Set(candidates.filter((dir): dir is string => dir !== undefined))]
}

function normalisedOrigin(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    return `${url.protocol}//${url.host}`.toLowerCase()
  } catch {
    return undefined
  }
}

export function parseServeCredential(raw: string): ServeCredential {
  const parsed: unknown = (() => {
    try {
      return JSON.parse(raw)
    } catch {
      throw new Error(`${SERVE_CREDENTIAL_FILE} is not valid JSON`)
    }
  })()
  const result = ServeCredentialSchema.safeParse(parsed)
  if (!result.success) throw new Error(`${SERVE_CREDENTIAL_FILE} does not have the expected shape`)
  return result.data
}

function readCandidate(file: string): string | undefined {
  try {
    const content = readFileSync(file, "utf8")
    return content.length <= MAX_CREDENTIAL_BYTES ? content : undefined
  } catch {
    return undefined
  }
}

export function readServeCredential(
  engineUrl: string,
  directories: readonly string[] = serveCredentialStateDirectories(),
): ServeCredential | undefined {
  const wanted = normalisedOrigin(engineUrl)
  if (!wanted) return undefined
  for (const directory of directories) {
    const content = readCandidate(path.join(directory, SERVE_CREDENTIAL_FILE))
    if (content === undefined) continue
    const credential = parseServeCredential(content)
    if (normalisedOrigin(credential.url) === wanted) return credential
  }
  return undefined
}

export function serveCredentialAuthorization(credential: ServeCredential): string {
  return `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString("base64")}`
}
