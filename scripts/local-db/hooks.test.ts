import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../packages/platform-core/src/testing/scratch-dir"
import { isUnderEnterpriseRoot, LOCAL_DB_HOOK_FILE, loadLocalDbHooks, localDbHookPaths } from "./hooks"

const scratches: ScratchDir[] = []

function repo(files: Record<string, string>): string {
  const dir = createScratchDirSync("local-db-hooks-")
  scratches.push(dir)
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir.path, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return dir.path
}

function editions(paths: readonly string[]): string {
  return JSON.stringify({
    schemaVersion: 1,
    enterpriseRoot: "pro",
    communityExport: { excludePaths: ["pro"] },
    enterprise: paths.map((path, index) => ({ id: `module-${index}`, path, kind: "npm", npm: null, crate: null })),
  })
}

afterEach(() => {
  for (const dir of scratches.splice(0)) removeScratchDirSync(dir)
})

describe("local database hooks", () => {
  it("finds no hook when the tree has no edition registry", () => {
    expect(localDbHookPaths(repo({ "package.json": "{}" }))).toEqual([])
  })

  it("finds no hook in a Community tree whose registered modules are absent", async () => {
    const root = repo({ "editions.json": editions(["pro/gateway", "pro/console"]) })
    expect(localDbHookPaths(root)).toEqual([])
    expect(await loadLocalDbHooks(root)).toEqual([])
  })

  it("loads the hook of every registered module that ships one", async () => {
    const hook = "export async function setupLocalDb() {}\n"
    const root = repo({
      "editions.json": editions(["pro/gateway", "pro/console"]),
      [join("pro/gateway", LOCAL_DB_HOOK_FILE)]: hook,
    })
    expect(localDbHookPaths(root)).toEqual([join(root, "pro/gateway", LOCAL_DB_HOOK_FILE)])
    const hooks = await loadLocalDbHooks(root)
    expect(hooks).toHaveLength(1)
    expect(typeof hooks[0]?.setupLocalDb).toBe("function")
  })

  it("ignores a registered module outside the enterprise root", async () => {
    const hook = "export async function setupLocalDb() {}\n"
    const root = repo({
      "editions.json": editions(["packages/console", "pro", "prolific/x", "pro/gateway"]),
      [join("packages/console", LOCAL_DB_HOOK_FILE)]: hook,
      [join("pro", LOCAL_DB_HOOK_FILE)]: hook,
      [join("prolific/x", LOCAL_DB_HOOK_FILE)]: hook,
      [join("pro/gateway", LOCAL_DB_HOOK_FILE)]: hook,
    })
    expect(localDbHookPaths(root)).toEqual([join(root, "pro/gateway", LOCAL_DB_HOOK_FILE)])
    expect(await loadLocalDbHooks(root)).toHaveLength(1)
  })

  it("accepts only paths below the enterprise root", () => {
    expect(isUnderEnterpriseRoot("pro/console", "pro")).toBe(true)
    expect(isUnderEnterpriseRoot("pro", "pro")).toBe(false)
    expect(isUnderEnterpriseRoot("prolific/x", "pro")).toBe(false)
    expect(isUnderEnterpriseRoot("packages/admin-console", "pro")).toBe(false)
  })

  it("refuses a hook file that does not export setupLocalDb", async () => {
    const root = repo({
      "editions.json": editions(["pro/gateway"]),
      [join("pro/gateway", LOCAL_DB_HOOK_FILE)]: "export const other = 1\n",
    })
    await expect(loadLocalDbHooks(root)).rejects.toThrow("does not export setupLocalDb")
  })
})
