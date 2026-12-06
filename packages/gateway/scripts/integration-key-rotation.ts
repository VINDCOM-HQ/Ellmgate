import { chmod, lstat, open, readFile, rename, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"

export type RotationOutcome = "locked" | "not_due" | "rotated"

export type RotationConfig = {
  gatewayUrl: string
  keyFile: string
  overlapSeconds: number
  fetchImpl?: typeof fetch
  timeoutMs?: number
  idempotencyKeyFactory?: () => string
}

const idempotencyKeyPattern = /^[A-Za-z0-9_-]{16,128}$/

function assertConfig(config: RotationConfig) {
  const url = new URL(config.gatewayUrl)
  if (process.platform === "win32") {
    throw new Error("integration key rotation requires POSIX private-file and directory-sync semantics")
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("GATEWAY_URL must be an HTTPS origin without credentials, a path, query, or fragment")
  }
  if (
    !config.keyFile ||
    !Number.isInteger(config.overlapSeconds) ||
    config.overlapSeconds < 1 ||
    config.overlapSeconds > 86_400
  ) {
    throw new Error("INTEGRATION_KEY_FILE and a valid INTEGRATION_KEY_OVERLAP_SECONDS are required")
  }
}

function isMissing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
}

async function assertPrivateRegularFile(path: string) {
  const stat = await lstat(path)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("rotation state file must be a regular file")
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error("rotation state file must not be group or world accessible")
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error("rotation state file must be owned by the scheduler user")
  }
}

async function syncDirectory(path: string) {
  const handle = await open(path, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function readPrivateToken(keyFile: string) {
  await assertPrivateRegularFile(keyFile)
  const token = (await readFile(keyFile, "utf8")).trim()
  if (!token.startsWith("igk_")) {
    throw new Error("integration key file is invalid")
  }
  return token
}

async function readPendingRequest(path: string) {
  try {
    await assertPrivateRegularFile(path)
  } catch (error) {
    if (isMissing(error)) {
      return undefined
    }
    throw error
  }
  const idempotencyKey = (await readFile(path, "utf8")).trim()
  if (!idempotencyKeyPattern.test(idempotencyKey)) {
    throw new Error("invalid pending request")
  }
  return idempotencyKey
}

async function writeNewPrivateFile(path: string, contents: string) {
  const handle = await open(path, "wx", 0o600)
  try {
    await handle.writeFile(contents, "utf8")
    await handle.sync()
    await chmod(path, 0o600)
  } finally {
    await handle.close()
  }
  await syncDirectory(dirname(path))
}

async function writeKeyAtomically(keyFile: string, token: string) {
  const temporaryFile = join(dirname(keyFile), `.${randomUUID()}.integration-key`)
  try {
    await writeNewPrivateFile(temporaryFile, `${token}\n`)
    await rename(temporaryFile, keyFile)
    await chmod(keyFile, 0o600)
    await syncDirectory(dirname(keyFile))
  } catch (error) {
    await unlink(temporaryFile).catch(() => undefined)
    throw error
  }
}

async function removePendingRequest(path: string) {
  try {
    await assertPrivateRegularFile(path)
  } catch (error) {
    if (isMissing(error)) {
      return
    }
    throw error
  }
  await unlink(path)
  await syncDirectory(dirname(path))
}

async function createLock(path: string) {
  const handle = await open(path, "wx", 0o600)
  try {
    const lock = { pid: process.pid, createdAt: new Date().toISOString() }
    await handle.writeFile(`${JSON.stringify(lock)}\n`, "utf8")
    await handle.sync()
    await chmod(path, 0o600)
  } catch (error) {
    await handle.close()
    throw error
  }
  await syncDirectory(dirname(path))
  return handle
}

async function acquireLock(path: string) {
  try {
    return await createLock(path)
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) {
      throw error
    }
    await assertPrivateRegularFile(path)
    return undefined
  }
}

async function fetchJson(fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number) {
  const response = await fetchImpl(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error("gateway rotation request failed")
  }
  return response.json() as Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function envelopeData(body: unknown): Record<string, unknown> | undefined {
  return isRecord(body) && isRecord(body.data) ? body.data : undefined
}

function parseRotationDue(body: unknown): boolean {
  const due = envelopeData(body)?.due
  if (typeof due !== "boolean") {
    throw new Error("rotation-status response was invalid")
  }
  return due
}

function parseRotatedToken(body: unknown): string {
  const token = envelopeData(body)?.plaintextToken
  if (typeof token !== "string" || !token.startsWith("igk_")) {
    throw new Error("rotation response was invalid")
  }
  return token
}

export async function runRotation(config: RotationConfig): Promise<RotationOutcome> {
  assertConfig(config)
  const gatewayUrl = new URL(config.gatewayUrl).origin
  const lockFile = `${config.keyFile}.rotate.lock`
  const pendingFile = `${config.keyFile}.rotate.pending`
  const fetchImpl = config.fetchImpl ?? fetch
  const timeoutMs = config.timeoutMs ?? 15_000
  const lock = await acquireLock(lockFile)
  if (!lock) {
    return "locked"
  }

  try {
    const currentToken = await readPrivateToken(config.keyFile)
    const headers = { Accept: "application/json", Authorization: `Bearer ${currentToken}` }
    let idempotencyKey = await readPendingRequest(pendingFile)
    if (!idempotencyKey) {
      const due = parseRotationDue(
        await fetchJson(
          fetchImpl,
          `${gatewayUrl}/api/v1/integration-access-keys/current/rotation-status`,
          { headers },
          timeoutMs,
        ),
      )
      if (!due) {
        return "not_due"
      }
      idempotencyKey = config.idempotencyKeyFactory?.() ?? randomUUID()
      if (!idempotencyKeyPattern.test(idempotencyKey)) {
        throw new Error("the Idempotency-Key must be 16 to 128 URL-safe characters")
      }
      await writeNewPrivateFile(pendingFile, `${idempotencyKey}\n`)
    }

    const rotatedToken = parseRotatedToken(
      await fetchJson(
        fetchImpl,
        `${gatewayUrl}/api/v1/integration-access-keys/current/rotations`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({ overlapSeconds: config.overlapSeconds }),
        },
        timeoutMs,
      ),
    )
    await writeKeyAtomically(config.keyFile, rotatedToken)
    await removePendingRequest(pendingFile)
    return "rotated"
  } finally {
    try {
      await lock.close()
    } finally {
      await unlink(lockFile).catch((error: unknown) => {
        if (!isMissing(error)) {
          throw error
        }
      })
    }
  }
}

export function parseOverlapSeconds(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error("INTEGRATION_KEY_OVERLAP_SECONDS must be a whole number")
  }
  const overlapSeconds = Number(raw)
  if (!Number.isSafeInteger(overlapSeconds)) {
    throw new Error("INTEGRATION_KEY_OVERLAP_SECONDS must be a whole number")
  }
  return overlapSeconds
}

export function envConfig(): RotationConfig {
  const gatewayUrl = process.env.GATEWAY_URL
  const keyFile = process.env.INTEGRATION_KEY_FILE
  const overlapSeconds = parseOverlapSeconds(process.env.INTEGRATION_KEY_OVERLAP_SECONDS ?? "1800")
  if (!gatewayUrl || !keyFile) {
    throw new Error("GATEWAY_URL and INTEGRATION_KEY_FILE are required")
  }
  return { gatewayUrl, keyFile, overlapSeconds }
}

if (import.meta.main) {
  Promise.resolve()
    .then(envConfig)
    .then(runRotation)
    .then((outcome) => {
      if (outcome === "locked") {
        console.error("integration key rotation skipped because its private lock exists")
      }
    })
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
}
