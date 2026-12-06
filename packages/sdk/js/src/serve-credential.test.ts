import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  parseServeCredential,
  readServeCredential,
  serveCredentialAuthorization,
  serveCredentialStateDirectories,
  SERVE_CREDENTIAL_FILE,
} from "./serve-credential.js"

const PASSWORD = "c2VydmUtY3JlZGVudGlhbC10ZXN0LXBhc3N3b3JkLTMy"
const credential = { url: "http://127.0.0.1:4096", username: "ellmgate", password: PASSWORD }

let stateDir = ""

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), "ellmgate-sdk-serve-credential-"))
})

afterEach(() => {
  const created = stateDir
  stateDir = ""
  if (created !== "") rmSync(created, { recursive: true, force: true })
})

function writeCredential(content: string) {
  writeFileSync(path.join(stateDir, SERVE_CREDENTIAL_FILE), content)
}

describe("serveCredentialStateDirectories", () => {
  it("looks in the test home the caller passes first, then the account home, under the Linux user root", () => {
    expect(
      serveCredentialStateDirectories({ XDG_STATE_HOME: "/xdg", HOME: "/home/user" }, "/home/runner", "linux", {
        testHome: "/test-home",
      }),
    ).toEqual(["/test-home/.local/share/ellmgate/state", "/home/runner/.local/share/ellmgate/state"])
  })

  it("never takes a test home from the environment, which Bun also fills from a .env file", () => {
    for (const env of [
      { ELLMGATE_TEST_HOME: "/planted" },
      { ELLMGATE_TEST_HOME: "/planted", NODE_ENV: "test" },
      { ELLMGATE_TEST_HOME: "/planted", NODE_ENV: "development" },
    ]) {
      const directories = serveCredentialStateDirectories(env, "/home/me", "linux")
      expect(directories).toEqual(["/home/me/.local/share/ellmgate/state"])
    }
    expect(serveCredentialStateDirectories({}, "/home/me", "linux", { testHome: "" })).toEqual([
      "/home/me/.local/share/ellmgate/state",
    ])
  })

  it("uses the macOS Application Support user root", () => {
    expect(serveCredentialStateDirectories({}, "/Users/me", "darwin")).toEqual([
      "/Users/me/Library/Application Support/ellmgate/state",
    ])
  })

  it("prefers LOCALAPPDATA on Windows, then the account home", () => {
    expect(
      serveCredentialStateDirectories({ LOCALAPPDATA: "E:\\Local" }, "C:\\Users\\me", "win32", { testHome: "D:\\t" }),
    ).toEqual([
      "D:\\t\\AppData\\Local\\Ellmgate\\state",
      "E:\\Local\\Ellmgate\\state",
      "C:\\Users\\me\\AppData\\Local\\Ellmgate\\state",
    ])
  })

  it("drops duplicates", () => {
    expect(
      serveCredentialStateDirectories({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "C:\\Users\\me", "win32"),
    ).toEqual(["C:\\Users\\me\\AppData\\Local\\Ellmgate\\state"])
  })

  it("never looks in the old state folder or XDG_STATE_HOME", () => {
    const directories = serveCredentialStateDirectories({ XDG_STATE_HOME: "/xdg" }, "/home/me", "linux")
    expect(directories).toEqual(["/home/me/.local/share/ellmgate/state"])
    expect(directories.some((dir) => dir.includes(".local/state") || dir.startsWith("/xdg"))).toBe(false)
  })
})

describe("readServeCredential", () => {
  it("reads the credential the engine wrote for the same url", () => {
    writeCredential(JSON.stringify(credential))
    expect(readServeCredential("http://127.0.0.1:4096/", [stateDir])).toEqual(credential)
    expect(readServeCredential("HTTP://127.0.0.1:4096", [stateDir])).toEqual(credential)
  })

  it("ignores a credential for another engine url", () => {
    writeCredential(JSON.stringify(credential))
    expect(readServeCredential("http://127.0.0.1:4097", [stateDir])).toBeUndefined()
    expect(readServeCredential("http://localhost:4096", [stateDir])).toBeUndefined()
  })

  it("returns nothing when no file exists", () => {
    expect(readServeCredential("http://127.0.0.1:4096", [stateDir])).toBeUndefined()
    expect(readServeCredential("not a url", [stateDir])).toBeUndefined()
  })

  it("rejects a malformed file without echoing its content", () => {
    writeCredential("{ not json")
    expect(() => readServeCredential("http://127.0.0.1:4096", [stateDir])).toThrow(/not valid JSON/)
    writeCredential(JSON.stringify({ ...credential, password: "short" }))
    expect(() => readServeCredential("http://127.0.0.1:4096", [stateDir])).toThrow(/expected shape/)
    writeCredential(JSON.stringify({ ...credential, extra: true }))
    expect(() => readServeCredential("http://127.0.0.1:4096", [stateDir])).toThrow(/expected shape/)
    writeCredential(JSON.stringify({ ...credential, username: "a:b" }))
    try {
      readServeCredential("http://127.0.0.1:4096", [stateDir])
    } catch (error) {
      expect(String(error)).not.toContain(PASSWORD)
    }
  })
})

describe("parseServeCredential", () => {
  it("accepts the engine's format", () => {
    expect(parseServeCredential(JSON.stringify(credential))).toEqual(credential)
  })
})

describe("serveCredentialAuthorization", () => {
  it("builds the basic authorization header", () => {
    expect(serveCredentialAuthorization(credential)).toBe(
      `Basic ${Buffer.from(`ellmgate:${PASSWORD}`).toString("base64")}`,
    )
  })
})
