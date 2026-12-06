import fsSync from "node:fs"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { KeychainHelperSeam, SEAM_KEYS, readSeam } from "./runtime-seams"
import { UntrustedPathError, inspectTrustedFile } from "./protected-path"

const KEYCHAIN_HELPER_NAME = "ellmgate-keychain-helper"
export const HELPER_NOT_FOUND = 4

export const HELPER_SIGN_IDENTIFIER = "com.vindcom.ellmgate.keychain-helper"
export const RELEASE_TEAM_ID = "5KNVDF7A39"
const DEVELOPER_ID_LEAF_OID = "1.2.840.113635.100.6.1.13"

const CODESIGN_PATH = "/usr/bin/codesign"

const ROOT_UID = 0
export const MACOS_PACKAGE_HELPER_PATH = "/Library/Application Support/ellmgate/bin/ellmgate-keychain-helper"

function testSeam(): KeychainHelperSeam | undefined {
  return readSeam(SEAM_KEYS.keychainHelper, KeychainHelperSeam)
}

function trustedOwnerUid(): number {
  return testSeam()?.trustedOwnerUid ?? ROOT_UID
}

function isManagedMode(): boolean {
  return testSeam()?.managed ?? true
}

function repoHelperPath(): string | undefined {
  try {
    return path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../../keychain-helper/dist",
      KEYCHAIN_HELPER_NAME,
    )
  } catch {
    return undefined
  }
}

export type KeychainHelperPolicy = {
  managed: boolean
  allowEnvOverride: boolean
  allowRepoHelper: boolean
  requireSignature: boolean
}

export function keychainHelperPolicy(): KeychainHelperPolicy {
  const managed = isManagedMode()
  return {
    managed,
    allowEnvOverride: !managed,
    allowRepoHelper: !managed,
    requireSignature: managed,
  }
}

function managedCandidates(): string[] {
  return process.platform === "darwin" ? [MACOS_PACKAGE_HELPER_PATH] : []
}

export function keychainHelperCandidates(): string[] {
  const policy = keychainHelperPolicy()
  if (policy.managed) return managedCandidates()
  return [
    path.join(path.dirname(process.execPath), KEYCHAIN_HELPER_NAME),
    process.platform === "darwin" ? MACOS_PACKAGE_HELPER_PATH : undefined,
    policy.allowRepoHelper ? repoHelperPath() : undefined,
    policy.allowEnvOverride ? process.env.ELLMGATE_KEYCHAIN_HELPER : undefined,
  ].filter((p): p is string => typeof p === "string" && p.length > 0)
}

export function keychainHelperPath(): string | null {
  for (const candidate of keychainHelperCandidates()) {
    try {
      fsSync.accessSync(candidate, fsSync.constants.X_OK)
      return candidate
    } catch {
      continue
    }
  }
  return null
}

const verifiedHelpers = new Map<string, string>()

function identityOf(stat: fsSync.BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":")
}

export function helperFileIdentity(helper: string): string {
  return identityOf(fsSync.statSync(path.resolve(helper), { bigint: true }))
}

function integrityFailure(resolved: string, reason: string): Error {
  return new Error(`keychain helper integrity check failed — ${resolved} ${reason} (OWASP ASVS V10.3.2, CWE-829).`)
}

function requireExecutable(resolved: string, mode: number): void {
  if ((mode & 0o111) === 0) throw integrityFailure(resolved, "is not executable")
}

function inspectManagedHelper(resolved: string): string {
  if (process.platform !== "darwin") {
    throw integrityFailure(resolved, "cannot be trusted: the managed keychain helper runs only on macOS")
  }
  try {
    const { stat } = inspectTrustedFile(resolved, { trustedOwnerUid: trustedOwnerUid() })
    requireExecutable(resolved, Number(stat.mode))
    return identityOf(stat)
  } catch (error) {
    if (error instanceof UntrustedPathError) throw integrityFailure(resolved, `is untrusted: ${error.message}`)
    throw error
  }
}

function inspectUnmanagedHelper(resolved: string): string {
  let stat: fsSync.BigIntStats
  try {
    stat = fsSync.statSync(resolved, { bigint: true })
  } catch (e) {
    throw new Error(`keychain helper integrity check failed — cannot stat ${resolved}: ${(e as Error).message}`)
  }
  if (!stat.isFile()) throw integrityFailure(resolved, "is not a regular file")
  const mode = Number(stat.mode)
  if ((mode & 0o022) !== 0) {
    throw integrityFailure(
      resolved,
      `is group/world-writable (mode ${(mode & 0o777).toString(8)}); refusing to execute a tamperable binary`,
    )
  }
  const getuid = process.getuid
  if (typeof getuid === "function") {
    const uid = getuid.call(process)
    const owner = Number(stat.uid)
    if (owner !== 0 && owner !== uid) {
      throw integrityFailure(
        resolved,
        `is owned by uid ${owner} (expected root or current user ${uid}); refusing to execute a foreign-owned binary`,
      )
    }
  }
  return identityOf(stat)
}

export function verifyHelperIntegrity(helper: string): void {
  const resolved = path.resolve(helper)
  const policy = keychainHelperPolicy()
  const identity = policy.managed ? inspectManagedHelper(resolved) : inspectUnmanagedHelper(resolved)
  if (verifiedHelpers.get(resolved) === identity) {
    return
  }

  if (process.platform === "darwin" && policy.requireSignature) {
    verifyCodesign(resolved)
  }

  verifiedHelpers.set(resolved, identity)
}

function verifyCodesign(resolved: string): void {
  if (!fsSync.existsSync(CODESIGN_PATH)) {
    throw new Error(
      `keychain helper integrity check failed — ${CODESIGN_PATH} not found; cannot verify the ` +
        `helper signature in managed mode (PCI DSS 3.6.1). Refusing to use an unverified helper.`,
    )
  }

  const strict = runCodesign(["--verify", "--strict", "--deep", "--", resolved])
  if (strict.status !== 0) {
    throw new Error(
      `keychain helper code signature rejected — signature invalid for ${resolved} ` +
        `(codesign --verify --strict --deep exit ${strict.status}): ${strict.stderr.trim()} ` +
        `(OWASP ASVS V6.4, CWE-347). Failing closed.`,
    )
  }

  const requirement = designatedRequirement()
  const matched = runCodesign(requirementCheckArgs(requirement, resolved))
  if (matched.status !== 0) {
    throw new Error(
      `keychain helper code signature rejected — ${resolved} is not signed by the Ellmgate release ` +
        `team (${requirement}) (codesign -R exit ${matched.status}): ` +
        `${matched.stderr.trim()}. Refusing to pipe the CEK to a foreign binary (CWE-347).`,
    )
  }
}

export function designatedRequirement(): string {
  return (
    `identifier "${HELPER_SIGN_IDENTIFIER}" and anchor apple generic and ` +
    `certificate leaf[field.${DEVELOPER_ID_LEAF_OID}] /* exists */ and ` +
    `certificate leaf[subject.OU] = "${RELEASE_TEAM_ID}"`
  )
}

export function requirementCheckArgs(requirement: string, resolvedPath: string): string[] {
  return ["--verify", `-R=${requirement}`, "--", resolvedPath]
}

function runCodesign(args: string[]): { status: number | null; stderr: string } {
  const res = spawnSync(CODESIGN_PATH, args, { encoding: "utf-8", timeout: 10_000 })
  if (res.error) {
    throw new Error(`keychain helper integrity check failed — could not run ${CODESIGN_PATH}: ${res.error.message}`)
  }
  return { status: res.status, stderr: res.stderr ?? "" }
}

function requireKeychainHelper(): string {
  const helper = keychainHelperPath()
  if (!helper) {
    throw new Error(
      "macOS keychain helper not found — refusing to use the keychain without it " +
        "(PCI DSS Req 3.5). Install the Ellmgate package from your administrator.",
    )
  }
  verifyHelperIntegrity(helper)
  return helper
}

function spawnResult(
  helper: string,
  args: string[],
  options?: { stdinData?: string; timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const timeoutMs = options?.timeoutMs ?? 10_000
  return new Promise((resolve, reject) => {
    const child = spawn(helper, args, { stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`keychain helper timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()))
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    if (options?.stdinData != null) child.stdin.write(options.stdinData)
    child.stdin.end()
  })
}

export async function helperStore(service: string, account: string, value: string): Promise<void> {
  const helper = requireKeychainHelper()
  const { code, stderr } = await spawnResult(helper, ["store", service, account], { stdinData: value })
  if (code !== 0) {
    throw new Error(`keychain helper 'store' failed (exit ${code}): ${stderr.trim()}`)
  }
}

export async function helperLoad(service: string, account: string): Promise<string | null> {
  const helper = requireKeychainHelper()
  const { code, stdout, stderr } = await spawnResult(helper, ["load", service, account])
  if (code === 0) return stdout.trim() || null
  if (code === HELPER_NOT_FOUND) return null
  throw new Error(`keychain helper 'load' failed (exit ${code}): ${stderr.trim()}`)
}

export async function helperDelete(service: string, account: string): Promise<void> {
  const helper = keychainHelperPath()
  if (!helper) return
  try {
    verifyHelperIntegrity(helper)
  } catch {
    return
  }
  await spawnResult(helper, ["delete", service, account]).catch(() => {})
}
