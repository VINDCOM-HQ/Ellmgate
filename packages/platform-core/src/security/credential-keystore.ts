import { spawn } from "node:child_process"
import { helperStore, helperLoad, helperDelete } from "./keychain-helper-client"
import { TestIsolation } from "./test-isolation"

const WINDOWS_TARGET_PREFIX = "Ellmgate/Cred/"
const KEYSTORE_SERVICE = "ellmgate"
const KEYSTORE_TYPE = "cred"
const MACOS_KEYCHAIN_SERVICE = `${KEYSTORE_SERVICE}-${KEYSTORE_TYPE}`

function execCli(
  command: string,
  args: string[],
  options?: { stdinData?: string; timeoutMs?: number },
): Promise<string> {
  const timeoutMs = options?.timeoutMs ?? 10_000
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`${command} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(`${command} exited ${code}: ${stderr.trim()}`))
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      reject(err)
    })
    if (options?.stdinData != null) child.stdin.write(options.stdinData + "\n")
    child.stdin.end()
  })
}

function validateId(id: string): void {
  if (!id || id.length === 0 || id.length > 200) {
    throw new Error("credential id must be 1..200 chars")
  }
  if (!/^[A-Za-z0-9:._-]+$/.test(id)) {
    throw new Error("credential id contains forbidden characters")
  }
}

export namespace CredentialKeystore {
  const testStore = new Map<string, string>()

  export async function store(id: string, value: string): Promise<void> {
    validateId(id)
    if (!TestIsolation.realKeystoreAllowed()) {
      testStore.set(id, value)
      return
    }
    if (process.platform === "win32") {
      const { credWrite } = await import("./win-credential-manager")
      credWrite(WINDOWS_TARGET_PREFIX + id, new TextEncoder().encode(value))
      return
    }
    if (process.platform === "darwin") {
      await helperStore(MACOS_KEYCHAIN_SERVICE, id, value)
      return
    }
    await execCli(
      "secret-tool",
      ["store", "--label=Ellmgate Credential", "service", KEYSTORE_SERVICE, "type", KEYSTORE_TYPE, "id", id],
      { stdinData: value },
    )
  }

  export async function load(id: string): Promise<string | null> {
    validateId(id)
    if (!TestIsolation.realKeystoreAllowed()) return testStore.get(id) ?? null
    if (process.platform === "darwin") {
      return helperLoad(MACOS_KEYCHAIN_SERVICE, id)
    }
    try {
      if (process.platform === "win32") {
        const { credRead } = await import("./win-credential-manager")
        const data = credRead(WINDOWS_TARGET_PREFIX + id)
        return data && data.length > 0 ? new TextDecoder().decode(data) : null
      }
      const result = await execCli("secret-tool", [
        "lookup",
        "service",
        KEYSTORE_SERVICE,
        "type",
        KEYSTORE_TYPE,
        "id",
        id,
      ])
      return result.trim() || null
    } catch {
      return null
    }
  }

  export async function remove(id: string): Promise<void> {
    validateId(id)
    if (!TestIsolation.realKeystoreAllowed()) {
      testStore.delete(id)
      return
    }
    try {
      if (process.platform === "win32") {
        const { credDelete } = await import("./win-credential-manager")
        credDelete(WINDOWS_TARGET_PREFIX + id)
        return
      }
      if (process.platform === "darwin") {
        await helperDelete(MACOS_KEYCHAIN_SERVICE, id)
        return
      }
      await execCli("secret-tool", ["clear", "service", KEYSTORE_SERVICE, "type", KEYSTORE_TYPE, "id", id])
    } catch {}
  }

  export function credentialId(kind: "provider" | "mcp" | "auth", tenantId: string, scope: string): string {
    const sanitize = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_")
    return `${kind}:${sanitize(tenantId)}:${sanitize(scope)}`
  }

  export async function removeStale(previous: Set<string>, current: Set<string>): Promise<number> {
    let removed = 0
    for (const id of previous) {
      if (current.has(id)) continue
      await remove(id)
      removed += 1
    }
    return removed
  }
}
