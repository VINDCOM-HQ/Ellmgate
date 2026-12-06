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

beforeEach(async () => {
  scratch = createScratchDirSync("ellmgate-vscode-dev-credential")
  stateDir = scratch.path
  await Bun.write(
    path.join(stateDir, "serve-credential.json"),
    JSON.stringify({ url: "http://127.0.0.1:4096", username: "ellmgate", password: PASSWORD }),
  )
})

afterEach(() => {
  if (scratch) removeScratchDirSync(scratch)
  scratch = undefined
  stateDir = ""
})

describe("DevEngineCredential.resolve", () => {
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
