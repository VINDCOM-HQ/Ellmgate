import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fsSync from "node:fs"
import path from "node:path"
import { PasswordHandoffFile } from "./password-handoff-file"
import { WindowsExecutableProbe } from "./windows-executable-probe"
import { WindowsSddl } from "./windows-sddl"
import type { ScratchDir } from "../testing/scratch-dir"
import { createTrustedChainScratchDir, removeTrustedChainScratchDir } from "../testing/trusted-chain-scratch"

describe("PasswordHandoffFile.assertPassword", () => {
  it("accepts one line of text within the TUI's 1024-byte limit, counting the newline", () => {
    expect(() => PasswordHandoffFile.assertPassword("a".repeat(1023))).not.toThrow()
    expect(() => PasswordHandoffFile.assertPassword("a".repeat(1024))).toThrow(/too long/)
    expect(() => PasswordHandoffFile.assertPassword("é".repeat(512))).toThrow(/too long/)
  })

  it("refuses an empty value or one with a control character", () => {
    expect(() => PasswordHandoffFile.assertPassword("")).toThrow(/empty/)
    for (const value of ["a\nb", "a\rb", "a\u0000b", "a\tb", "a\u007fb"]) {
      expect(() => PasswordHandoffFile.assertPassword(value)).toThrow(/control character/)
    }
  })
})

describe("PasswordHandoffFile.create with injected folders", () => {
  it("removes the folder when writing the file fails", async () => {
    const created: string[] = []
    const removed: string[] = []
    const attempt = PasswordHandoffFile.create("secret", {
      platform: "linux",
      makeFolder: async () => {
        created.push("/run/user/501/ellmgate-tui-x")
        return "/run/user/501/ellmgate-tui-x"
      },
      writeFile: () => {
        throw new Error("disk full")
      },
      removeFile: () => undefined,
      removeFolder: (folder) => removed.push(folder),
    })
    await expect(attempt).rejects.toThrow(/disk full/)
    expect(removed).toEqual(created)
  })

  it("writes the password with one trailing newline and cleans up once", async () => {
    const writes: Array<{ target: string; data: string }> = []
    const removedFiles: string[] = []
    const removedFolders: string[] = []
    const handoff = await PasswordHandoffFile.create("secret", {
      platform: "linux",
      makeFolder: async () => "/run/user/501/ellmgate-tui-x",
      writeFile: (target, data) => writes.push({ target, data }),
      removeFile: (target) => removedFiles.push(target),
      removeFolder: (folder) => removedFolders.push(folder),
    })
    expect(handoff.path).toBe(path.join("/run/user/501/ellmgate-tui-x", "attach-password"))
    expect(writes).toEqual([{ target: handoff.path, data: "secret\n" }])
    handoff.dispose()
    handoff.dispose()
    expect(removedFiles).toEqual([handoff.path])
    expect(removedFolders).toEqual(["/run/user/501/ellmgate-tui-x"])
  })

  it("refuses a bad password before creating anything", async () => {
    const created: string[] = []
    await expect(
      PasswordHandoffFile.create("a\nb", {
        platform: "linux",
        makeFolder: async () => {
          created.push("x")
          return "x"
        },
        writeFile: () => undefined,
        removeFile: () => undefined,
        removeFolder: () => undefined,
      }),
    ).rejects.toThrow(/control character/)
    expect(created).toEqual([])
  })
})

const posixHost = process.platform === "win32" ? describe.skip : describe

posixHost("PasswordHandoffFile on a real Unix host", () => {
  let scratch: ScratchDir | undefined

  beforeEach(async () => {
    scratch = await createTrustedChainScratchDir("ellmgate-handoff")
  })

  afterEach(async () => {
    await removeTrustedChainScratchDir(scratch)
    scratch = undefined
  })

  it("creates a private 0700 folder and a private 0600 file the user owns, then removes both", async () => {
    const base = fsSync.realpathSync(scratch?.path ?? "")
    const handoff = await PasswordHandoffFile.create(
      "secret",
      PasswordHandoffFile.defaultDeps(() => base),
    )
    const folder = fsSync.lstatSync(handoff.folder)
    const file = fsSync.lstatSync(handoff.path)
    const uid = process.getuid?.()
    expect(path.dirname(handoff.folder)).toBe(base)
    expect(folder.isDirectory() && !folder.isSymbolicLink()).toBe(true)
    expect(folder.mode & 0o777).toBe(0o700)
    expect(folder.uid).toBe(uid ?? folder.uid)
    expect(file.isFile()).toBe(true)
    expect(file.mode & 0o777).toBe(0o600)
    expect(file.nlink).toBe(1)
    expect(file.uid).toBe(uid ?? file.uid)
    expect(fsSync.readFileSync(handoff.path, "utf-8")).toBe("secret\n")
    handoff.dispose()
    expect(fsSync.existsSync(handoff.folder)).toBe(false)
  })

  it("still removes the folder after the TUI has deleted the file", async () => {
    const base = fsSync.realpathSync(scratch?.path ?? "")
    const handoff = await PasswordHandoffFile.create(
      "secret",
      PasswordHandoffFile.defaultDeps(() => base),
    )
    fsSync.unlinkSync(handoff.path)
    handoff.dispose()
    expect(fsSync.existsSync(handoff.folder)).toBe(false)
  })
})

const windowsHost = process.platform === "win32" ? describe : describe.skip

async function descriptor(target: string, directory: boolean): Promise<string> {
  const kind = directory ? "Directory" : "File"
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sections = [System.Security.AccessControl.AccessControlSections]'Owner, Access'",
    `[System.IO.${kind}]::GetAccessControl('${target.replace(/'/g, "''")}', $sections).GetSecurityDescriptorSddlForm($sections)`,
    "[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  ].join("\n")
  return WindowsExecutableProbe.runPowerShell(script)
}

windowsHost("PasswordHandoffFile on a real Windows host", () => {
  it("creates a folder with a protected access list for only the user and SYSTEM, and a file that inherits it", async () => {
    const handoff = await PasswordHandoffFile.create("secret")
    try {
      expect(handoff.folder.toLowerCase()).toContain("\\appdata\\local\\ellmgate\\terminal-handoff\\")
      const [folderSddl = "", user = ""] = (await descriptor(handoff.folder, true)).trim().split(/\r?\n/)
      const [fileSddl = ""] = (await descriptor(handoff.path, false)).trim().split(/\r?\n/)
      expect(folderSddl).toMatch(/D:P/)
      for (const sddl of [folderSddl, fileSddl]) {
        const parsed = WindowsSddl.parse(sddl)
        expect(parsed.owner).toBe(user)
        const grantees = new Set(
          (parsed.aces ?? []).filter((ace) => ace.kind === "allow" && !ace.inheritOnly).map((ace) => ace.sid),
        )
        expect([...grantees].sort()).toEqual(["S-1-5-18", user].sort())
      }
      expect(fsSync.readFileSync(handoff.path, "utf-8")).toBe("secret\n")
      expect(fsSync.lstatSync(handoff.folder).isSymbolicLink()).toBe(false)
    } finally {
      handoff.dispose()
    }
    expect(fsSync.existsSync(handoff.folder)).toBe(false)
  }, 30_000)
})
