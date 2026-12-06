import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"
import { principalPassword } from "../console/principals"
import { recoveryPrivateKey } from "../stack/recovery-key"
import { fakeMcpSecret, type StackState } from "../stack/state"
import { botLaneSecrets } from "../bot/lane"
import { extensionNeedles } from "../extension/runtime"
import { reportMarker } from "./report-marker"

export type Needle = { readonly label: string; readonly value: string }
export type Leak = { readonly file: string; readonly label: string }

const SKIPPED_NAMES = new Set(["state.json", "cargo-target", "bin", "builds", "node_modules"])
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MIN_NEEDLE_LENGTH = 12

const PATTERNS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "a signed token (JWT)", pattern: /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}/g },
  { label: "an integration access key", pattern: /igk_[A-Za-z0-9_-]{16,}/g },
  { label: "a device enrolment token", pattern: /egt_[0-9a-fA-F-]{36}\.[A-Za-z0-9_-]{16,}/g },
  { label: "a private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
]

function redactedMarker(label: string): string {
  return reportMarker(`redacted: ${label}`)
}

export function scrub(text: string, needles: readonly Needle[]): string {
  const withoutValues = needles
    .filter((needle) => needle.value.length >= MIN_NEEDLE_LENGTH)
    .reduce((current, needle) => current.split(needle.value).join(redactedMarker(needle.label)), text)
  return PATTERNS.reduce(
    (current, { label, pattern }) => current.replace(pattern, redactedMarker(label)),
    withoutValues,
  )
}

function recoveryNeedles(stored: string | undefined): Needle[] {
  const privateKey = recoveryPrivateKey(stored)
  return privateKey === null ? [] : [{ label: "the deployment recovery key", value: privateKey }]
}

export function stateNeedles(state: StackState | null): Needle[] {
  if (state === null) return []
  const secrets = state.secrets
  const bot = botLaneSecrets(secrets.controlToken)
  const privateKeyBody = secrets.entitlementPrivateKeyPem
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("-----"))
    .join("")
  return [
    { label: "the Postgres password", value: secrets.postgresPassword },
    { label: "the console database password", value: secrets.consolePassword },
    { label: "the console encryption key", value: secrets.encryptionKey },
    { label: "the gateway encryption key", value: secrets.gatewayEncryptionKey },
    { label: "the console to gateway secret", value: secrets.consoleToGateway },
    { label: "the gateway to console secret", value: secrets.gatewayToConsole },
    { label: "the setup token", value: secrets.setupToken },
    { label: "the owner password", value: secrets.ownerPassword },
    { label: "the control token", value: secrets.controlToken },
    ...recoveryNeedles(secrets.recoveryKey),
    { label: "the entitlement signing key", value: privateKeyBody.slice(0, 64) },
    { label: "the fake MCP server secret", value: fakeMcpSecret(state) },
    { label: "the bot lane adapter password", value: bot.adapterPassword },
    { label: "the bot lane key-encryption key", value: bot.kek },
    ...extensionNeedles(state),
    ...ownerCredentialNeedles(state),
  ]
}

export function ownerCredentialNeedles(state: StackState): Needle[] {
  const held = state.ownerCredentials
  const cookies = Object.entries(held.consoleCookies).map(([name, value]) => ({
    label: `the owner's kept console cookie ${name}`,
    value,
  }))
  const tokens = (["webui", "engine"] as const).flatMap((client) => {
    const token = held[client]
    if (token === null) return []
    const refresh =
      token.refreshToken === null
        ? []
        : [{ label: `the owner's kept ${client} refresh token`, value: token.refreshToken }]
    return [{ label: `the owner's kept ${client} access token`, value: token.accessToken }, ...refresh]
  })
  return [...cookies, ...tokens]
}

export function principalNeedles(
  state: StackState | null,
  cases: readonly { readonly id: string; readonly principals: Readonly<Record<string, unknown>> }[],
): Needle[] {
  if (state === null) return []
  const token = state.secrets.controlToken
  return cases.flatMap((spec) =>
    Object.keys(spec.principals).flatMap((name) =>
      (["temporary", "final"] as const).map((stage) => ({
        label: `the ${stage} password of principal ${name} in ${spec.id}`,
        value: principalPassword(token, spec.id, name, stage),
      })),
    ),
  )
}

export function keyNeedles(env: Readonly<Record<string, string | undefined>>, names: readonly string[]): Needle[] {
  return names.flatMap((name) => {
    const value = env[name]?.trim()
    return value === undefined || value.length === 0 ? [] : [{ label: name, value }]
  })
}

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return []
  const info = statSync(path)
  if (info.isFile()) return [path]
  if (!info.isDirectory()) return []
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED_NAMES.has(entry.name)) return []
    const child = join(path, entry.name)
    if (entry.isSymbolicLink()) return []
    if (entry.isDirectory()) return filesUnder(child)
    return entry.isFile() ? [child] : []
  })
}

function patternScope(file: string, roots: readonly string[]): boolean {
  if (roots.includes(file)) return true
  return file.split(sep).includes("logs")
}

function leaksIn(file: string, needles: readonly Needle[], patterned: boolean): Leak[] {
  if (statSync(file).size > MAX_FILE_BYTES) return [{ file, label: "a file too large to scan" }]
  const bytes = readFileSync(file)
  const found = needles
    .filter((needle) => needle.value.length >= MIN_NEEDLE_LENGTH && bytes.includes(needle.value))
    .map((needle) => ({ file, label: needle.label }))
  if (!patterned) return found
  const text = bytes.toString("latin1")
  return [
    ...found,
    ...PATTERNS.filter(({ pattern }) => text.search(pattern) !== -1).map(({ label }) => ({ file, label })),
  ]
}

export function findLeaks(roots: readonly string[], needles: readonly Needle[]): Leak[] {
  return roots
    .flatMap((root) => filesUnder(root).map((file) => ({ root, file })))
    .flatMap(({ root, file }) =>
      leaksIn(file, needles, patternScope(file, roots)).map((leak) => ({
        ...leak,
        file: file === root ? basename(file) : relative(root, file),
      })),
    )
}
