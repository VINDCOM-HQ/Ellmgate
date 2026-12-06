import { afterEach, describe, expect, test } from "bun:test"
import { access, chmod, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createScratchDir, removeScratchDir, type ScratchDir } from "../../platform-core/src/testing/scratch-dir"

import { parseOverlapSeconds, runRotation, type RotationConfig } from "./integration-key-rotation"

const idempotencyKey = "11111111-1111-4111-8111-111111111111"
const directories: ScratchDir[] = []

async function fixture() {
  const scratch = await createScratchDir("ellmgate-rotation")
  directories.push(scratch)
  const directory = scratch.path
  const keyFile = join(directory, "integration.key")
  await writeFile(keyFile, "igk_old\n", { mode: 0o600 })
  await chmod(keyFile, 0o600)
  return { directory, keyFile }
}

function mockFetch(handler: (url: string, init: RequestInit) => Promise<Response> | Response) {
  return ((input: string | URL | Request, init?: RequestInit) => handler(String(input), init ?? {})) as typeof fetch
}

function config(keyFile: string, fetchImpl: typeof fetch): RotationConfig {
  return {
    gatewayUrl: "https://gateway.example.test",
    keyFile,
    overlapSeconds: 30,
    fetchImpl,
    idempotencyKeyFactory: () => idempotencyKey,
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => removeScratchDir(directory)))
})

describe("integration key rotation", () => {
  test("not due leaves no durable pending request and always releases the lock", async () => {
    const { keyFile } = await fixture()
    const calls: Array<{ url: string; init: RequestInit }> = []
    const outcome = await runRotation(
      config(
        keyFile,
        mockFetch(async (url, init) => {
          calls.push({ url, init })
          return new Response(JSON.stringify({ data: { due: false } }))
        }),
      ),
    )

    expect(outcome).toBe("not_due")
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toEndWith("/rotation-status")
    expect(calls[0]?.init.redirect).toBe("error")
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
    await expect(access(`${keyFile}.rotate.lock`)).rejects.toThrow()
    await expect(access(`${keyFile}.rotate.pending`)).rejects.toThrow()
  })

  test("lost rotate response retries the durable request directly with the predecessor key", async () => {
    const { keyFile } = await fixture()
    const payloads: Array<{ token: string; idempotencyKey: string; body: unknown }> = []
    let rotateCalls = 0
    const fetchImpl = mockFetch(async (url, init) => {
      if (url.endsWith("/rotation-status")) {
        return new Response(JSON.stringify({ data: { due: true } }))
      }
      rotateCalls += 1
      const headers = init.headers as Record<string, string>
      payloads.push({
        token: String(headers.Authorization),
        idempotencyKey: String(headers["Idempotency-Key"]),
        body: JSON.parse(String(init.body)),
      })
      if (rotateCalls === 1) {
        throw new TypeError("connection reset after rotation")
      }
      return new Response(JSON.stringify({ data: { plaintextToken: "igk_new" } }))
    })

    await expect(runRotation(config(keyFile, fetchImpl))).rejects.toThrow("connection reset")
    expect((await readFile(`${keyFile}.rotate.pending`, "utf8")).trim()).toBe(idempotencyKey)
    expect((await readFile(keyFile, "utf8")).trim()).toBe("igk_old")

    await expect(runRotation(config(keyFile, fetchImpl))).resolves.toBe("rotated")
    expect(payloads).toEqual([
      { token: "Bearer igk_old", idempotencyKey, body: { overlapSeconds: 30 } },
      { token: "Bearer igk_old", idempotencyKey, body: { overlapSeconds: 30 } },
    ])
    expect((await readFile(keyFile, "utf8")).trim()).toBe("igk_new")
    await expect(access(`${keyFile}.rotate.pending`)).rejects.toThrow()
  })

  test("a pending request survives key persistence and recovers without a due check", async () => {
    const { keyFile } = await fixture()
    await writeFile(keyFile, "igk_new\n", { mode: 0o600 })
    await chmod(keyFile, 0o600)
    await writeFile(`${keyFile}.rotate.pending`, `${idempotencyKey}\n`, { mode: 0o600 })
    await chmod(`${keyFile}.rotate.pending`, 0o600)
    const calls: string[] = []
    const outcome = await runRotation(
      config(
        keyFile,
        mockFetch(async (url) => {
          calls.push(url)
          return new Response(JSON.stringify({ data: { plaintextToken: "igk_new" } }))
        }),
      ),
    )

    expect(outcome).toBe("rotated")
    expect(calls).toEqual(["https://gateway.example.test/api/v1/integration-access-keys/current/rotations"])
    await expect(access(`${keyFile}.rotate.pending`)).rejects.toThrow()
  })

  test("a concurrent scheduler invocation observes the lock and does not dispatch", async () => {
    const { keyFile } = await fixture()
    let releaseRotate: (() => void) | undefined
    const rotateEntered = new Promise<void>((resolve) => {
      releaseRotate = resolve
    })
    let allowRotate: (() => void) | undefined
    const rotateRelease = new Promise<void>((resolve) => {
      allowRotate = resolve
    })
    const fetchImpl = mockFetch(async (url) => {
      if (url.endsWith("/rotation-status")) {
        return new Response(JSON.stringify({ data: { due: true } }))
      }
      releaseRotate?.()
      await rotateRelease
      return new Response(JSON.stringify({ data: { plaintextToken: "igk_new" } }))
    })

    const first = runRotation(config(keyFile, fetchImpl))
    await rotateEntered
    await expect(runRotation(config(keyFile, fetchImpl))).resolves.toBe("locked")
    allowRotate?.()
    await expect(first).resolves.toBe("rotated")
  })

  test("refuses gateway replies outside the data envelope without rotating", async () => {
    const { keyFile } = await fixture()
    const bareDue = mockFetch(async () => new Response(JSON.stringify({ due: true })))
    await expect(runRotation(config(keyFile, bareDue))).rejects.toThrow("rotation-status response was invalid")

    const bareRotation = mockFetch(async (url) =>
      url.endsWith("/rotation-status")
        ? new Response(JSON.stringify({ data: { due: true } }))
        : new Response(JSON.stringify({ plaintextToken: "igk_new" })),
    )
    await expect(runRotation(config(keyFile, bareRotation))).rejects.toThrow("rotation response was invalid")
    expect((await readFile(keyFile, "utf8")).trim()).toBe("igk_old")
  })

  test("leaves an orphaned lock for an operator to verify and remove", async () => {
    const { keyFile } = await fixture()
    const lockFile = `${keyFile}.rotate.lock`
    await writeFile(lockFile, `${JSON.stringify({ pid: 999_999_999, createdAt: new Date().toISOString() })}\n`, {
      mode: 0o600,
    })
    await chmod(lockFile, 0o600)
    const calls: string[] = []
    const fetchImpl = mockFetch(async (url) => {
      calls.push(url)
      return new Response(JSON.stringify({ data: { due: false } }))
    })
    await expect(runRotation(config(keyFile, fetchImpl))).resolves.toBe("locked")
    expect(calls).toEqual([])
    expect((await readFile(lockFile, "utf8")).trim()).toContain('"pid":999999999')

    await rm(lockFile)
    await expect(runRotation(config(keyFile, fetchImpl))).resolves.toBe("not_due")
  })

  test("rejects group-readable state files and does not overwrite a pending request", async () => {
    const { keyFile } = await fixture()
    await writeFile(`${keyFile}.rotate.pending`, `${idempotencyKey}\n`, { mode: 0o600 })
    await chmod(`${keyFile}.rotate.pending`, 0o640)
    await expect(
      runRotation(
        config(
          keyFile,
          mockFetch(async () => new Response("{}")),
        ),
      ),
    ).rejects.toThrow("must not be group or world accessible")
    expect((await readFile(`${keyFile}.rotate.pending`, "utf8")).trim()).toBe(idempotencyKey)
    await expect(access(`${keyFile}.rotate.lock`)).rejects.toThrow()
  })

  test("rejects a symlinked integration key file", async () => {
    const { directory, keyFile } = await fixture()
    const target = join(directory, "target.key")
    await writeFile(target, "igk_old\n", { mode: 0o600 })
    await rm(keyFile)
    await symlink(target, keyFile)
    await expect(
      runRotation(
        config(
          keyFile,
          mockFetch(async () => new Response("{}")),
        ),
      ),
    ).rejects.toThrow("must be a regular file")
  })

  test("rejects non-HTTPS gateway endpoints before reading or dispatching", async () => {
    const { keyFile } = await fixture()
    const fetchImpl = mockFetch(async () => {
      throw new Error("fetch must not run")
    })
    await expect(
      runRotation({ ...config(keyFile, fetchImpl), gatewayUrl: "http://gateway.example.test" }),
    ).rejects.toThrow("must be an HTTPS origin")
  })

  test("requires an HTTPS origin without paths, queries, or fragments", async () => {
    const { keyFile } = await fixture()
    const fetchImpl = mockFetch(async () => {
      throw new Error("fetch must not run")
    })
    for (const gatewayUrl of [
      "https://gateway.example.test/v1",
      "https://gateway.example.test/?redirect=true",
      "https://gateway.example.test/#fragment",
    ]) {
      await expect(runRotation({ ...config(keyFile, fetchImpl), gatewayUrl })).rejects.toThrow(
        "must be an HTTPS origin",
      )
    }
  })

  test("parses the overlap environment value exactly", () => {
    expect(parseOverlapSeconds("1800")).toBe(1800)
    expect(() => parseOverlapSeconds("1800garbage")).toThrow("whole number")
    expect(() => parseOverlapSeconds("1.5")).toThrow("whole number")
  })

  test("requires a positive overlap to preserve lost-response recovery", async () => {
    const { keyFile } = await fixture()
    await expect(
      runRotation({
        ...config(
          keyFile,
          mockFetch(async () => new Response("{}")),
        ),
        overlapSeconds: 0,
      }),
    ).rejects.toThrow("valid INTEGRATION_KEY_OVERLAP_SECONDS")
  })
})
