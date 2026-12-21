import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import path from "path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../../../packages/platform-core/src/testing/scratch-dir"
import { DevEngineCredential } from "./dev-engine-credential"

const PASSWORD = "c2VydmUtY3JlZGVudGlhbC10ZXN0LXBhc3N3b3JkLTMy"
const none = { username: undefined, password: undefined }
let scratch: ScratchDir | undefined
let stateDir = ""
const originalMode = process.env.ELLMGATE_ENV

beforeEach(async () => {
  process.env.ELLMGATE_ENV = "development"
  scratch = createScratchDirSync("ellmgate-vscode-dev-credential")
  stateDir = scratch.path
  await Bun.write(
    path.join(stateDir, "serve-credential.json"),
    JSON.stringify({ url: "http://127.0.0.1:4096", username: "ellmgate", password: PASSWORD }),
  )
})

afterEach(() => {
  if (originalMode === undefined) delete process.env.ELLMGATE_ENV
  else process.env.ELLMGATE_ENV = originalMode
  if (scratch) removeScratchDirSync(scratch)
  scratch = undefined
  stateDir = ""
})

describe("DevEngineCredential.resolve", () => {
  it("refuses production plaintext even for loopback before reading credentials", () => {
    process.env.ELLMGATE_ENV = "production"
    expect(() => DevEngineCredential.resolve("http://127.0.0.1:4096", none, [stateDir])).toThrow()
    delete process.env.ELLMGATE_ENV
    expect(() => DevEngineCredential.resolve("http://127.0.0.1:4096", none, [stateDir])).toThrow()
  })
  it("preserves developer HTTPS and pins the localhost alias to loopback", () => {
    expect(DevEngineCredential.baseUrl("https://engine.example.test:9443/engine/")).toBe(
      "https://engine.example.test:9443/engine",
    )
    expect(DevEngineCredential.baseUrl("http://localhost:4096")).toBe("http://127.0.0.1:4096")
    expect(DevEngineCredential.baseUrl("http://[::1]:4096")).toBe("http://[::1]:4096")
  })

  it.each([
    "http://engine.example.test:4096",
    "http://192.0.2.9:4096",
    "http://127.1:4096",
    "https://user@engine.example.test",
    "https://engine.example.test/?query=one",
    "https://engine.example.test/engine?",
    "https://engine.example.test/engine#",
  ])("refuses an unsafe developer Engine address before resolving credentials: %s", (url) => {
    expect(() => DevEngineCredential.resolve(url, { username: undefined, password: "explicit" }, [stateDir])).toThrow(
      "must use HTTPS or loopback HTTP",
    )
  })

  it("prefers the explicit developer password", () => {
    expect(
      DevEngineCredential.resolve("http://127.0.0.1:4096", { username: undefined, password: "explicit" }, [stateDir]),
    ).toEqual({ username: "ellmgate", password: "explicit" })
  })

  it("reads the credential `bun run serve:agent` wrote for the same url", () => {
    expect(DevEngineCredential.resolve("http://127.0.0.1:4096", none, [stateDir])).toEqual({
      username: "ellmgate",
      password: PASSWORD,
    })
  })

  it("ignores a credential for another engine", () => {
    expect(DevEngineCredential.resolve("http://127.0.0.1:5000", none, [stateDir])).toBeUndefined()
  })
})
