import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDir, removeScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { CompromisedPasswordList } from "../src/lib/server/compromised-password-list"
import { CompromisedPasswordListBuild } from "./build-compromised-password-list"

const encoder = new TextEncoder()

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

describe("CompromisedPasswordListBuild.selectPasswords", () => {
  test("keeps 12 to 128 code points after NFC in rank order", () => {
    const text = ["short", "kangaroo-island-2026", "x".repeat(129), "wombat-wombat", "🦘".repeat(12)].join("\n")
    expect(CompromisedPasswordListBuild.selectPasswords(text, 10)).toEqual([
      "kangaroo-island-2026",
      "wombat-wombat",
      "🦘".repeat(12),
    ])
  })

  test("measures length after NFC, so a ligature stays one character and a decomposed accent counts once", () => {
    const ligatures = String.fromCodePoint(0xfb01).repeat(12)
    expect(CompromisedPasswordListBuild.selectPasswords(ligatures, 10)).toEqual([ligatures])
    expect(CompromisedPasswordListBuild.selectPasswords(String.fromCodePoint(0xfb01).repeat(6), 10)).toEqual([])
    const decomposed = "cafe\u0301-sunrise-1"
    expect(CompromisedPasswordListBuild.selectPasswords(decomposed, 10)).toEqual([decomposed.normalize("NFC")])
  })

  test("de-duplicates on the NFC form and keeps the first occurrence", () => {
    const text = ["caf\u00e9-sunrise-1", "cafe\u0301-sunrise-1", "harbour-bridge-1"].join("\r\n")
    expect(CompromisedPasswordListBuild.selectPasswords(text, 10)).toEqual(["caf\u00e9-sunrise-1", "harbour-bridge-1"])
  })

  test("keeps a full-width password distinct from its ASCII form", () => {
    const text = ["outback-sunrise", "ｏｕｔｂａｃｋ-sunrise"].join("\n")
    expect(CompromisedPasswordListBuild.selectPasswords(text, 10)).toEqual([
      "outback-sunrise",
      "ｏｕｔｂａｃｋ-sunrise",
    ])
  })

  test("stops at the limit", () => {
    const text = Array.from({ length: 50 }, (_, index) => `password-rank-${index}`).join("\n")
    const selected = CompromisedPasswordListBuild.selectPasswords(text, 5)
    expect(selected).toHaveLength(5)
    expect(selected[4]).toBe("password-rank-4")
  })

  test("skips lines with control characters or undecodable bytes", () => {
    const bom = String.fromCodePoint(0xfeff)
    const replacement = String.fromCodePoint(0xfffd)
    const tab = String.fromCodePoint(0x09)
    const text = [`${bom}first-line-with-bom`, `tab${tab}inside-password`, `bad${replacement}bytes-password`].join(
      String.fromCodePoint(0x0a),
    )
    expect(CompromisedPasswordListBuild.selectPasswords(text, 10)).toEqual(["first-line-with-bom"])
  })

  test("an empty source selects nothing", () => {
    expect(CompromisedPasswordListBuild.selectPasswords("", 10)).toEqual([])
  })
})

describe("CompromisedPasswordListBuild.build", () => {
  const source = encoder.encode(["kangaroo-island-2026", "short", "Kangaroo Island 2026", "wombat-wombat"].join("\n"))

  test("refuses a source whose SHA-256 does not match the pin", () => {
    expect(() => CompromisedPasswordListBuild.build(source, { expectedSha256: "0".repeat(64), limit: 10 })).toThrow(
      /SHA-256/,
    )
  })

  test("encodes the selection as a sorted hash-prefix list the runtime can read", () => {
    const result = CompromisedPasswordListBuild.build(source, { expectedSha256: sha256(source), limit: 10 })
    expect(result.selected).toBe(3)
    expect(result.entries).toBe(2)
    const list = CompromisedPasswordList.fromBytes(result.bytes)
    expect(list.has("kangaroo-island-2026")).toBe(true)
    expect(list.has("wombat-wombat")).toBe(true)
    expect(list.has("short")).toBe(false)
  })

  test("never carries plaintext into the output", () => {
    const result = CompromisedPasswordListBuild.build(source, { expectedSha256: sha256(source), limit: 10 })
    expect(Buffer.from(result.bytes).includes(Buffer.from("kangaroo"))).toBe(false)
  })
})

describe("CompromisedPasswordListBuild.run", () => {
  test("writes the list for a pinned source and reports only counts", async () => {
    const dir = await createScratchDir("ellmgate-compromised-build")
    try {
      const sourcePath = join(dir.path, "source.txt")
      const outPath = join(dir.path, "out.bin")
      const bytes = encoder.encode("kangaroo-island-2026\nwombat-wombat\n")
      writeFileSync(sourcePath, bytes)
      const lines: string[] = []
      const code = CompromisedPasswordListBuild.run([sourcePath, "--out", outPath], {
        expectedSha256: sha256(bytes),
        stdout: (line) => lines.push(line),
        stderr: (line) => lines.push(line),
      })
      expect(code).toBe(0)
      expect((await CompromisedPasswordList.load(outPath))?.size).toBe(2)
      expect(lines.join("\n")).not.toContain("kangaroo")
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("fails without writing when the source hash does not match", async () => {
    const dir = await createScratchDir("ellmgate-compromised-build")
    try {
      const sourcePath = join(dir.path, "source.txt")
      const outPath = join(dir.path, "out.bin")
      writeFileSync(sourcePath, "kangaroo-island-2026\n")
      const errors: string[] = []
      const code = CompromisedPasswordListBuild.run([sourcePath, "--out", outPath], {
        expectedSha256: "0".repeat(64),
        stdout: () => {},
        stderr: (line) => errors.push(line),
      })
      expect(code).toBe(1)
      expect(existsSync(outPath)).toBe(false)
      expect(errors.join("\n")).toMatch(/SHA-256/)
    } finally {
      await removeScratchDir(dir)
    }
  })

  test("prints usage and fails without a source path", () => {
    const errors: string[] = []
    const code = CompromisedPasswordListBuild.run([], {
      expectedSha256: "0".repeat(64),
      stdout: () => {},
      stderr: (line) => errors.push(line),
    })
    expect(code).toBe(2)
    expect(errors.join("\n")).toMatch(/Usage/)
  })
})

describe("committed compromised password list", () => {
  test("is the pinned SecLists build, sorted and above 10,000 entries", () => {
    const path = CompromisedPasswordListBuild.DEFAULT_OUTPUT_PATH
    const bytes = new Uint8Array(readFileSync(path))
    const list = CompromisedPasswordList.fromBytes(bytes)
    expect(list.size).toBeGreaterThan(10_000)
    expect(list.size).toBeLessThanOrEqual(CompromisedPasswordListBuild.MAX_ENTRIES)
    const table = Buffer.from(bytes)
    const width = CompromisedPasswordList.ENTRY_BYTES
    const outOfOrder = Array.from({ length: list.size - 1 }, (_, index) =>
      table.compare(table, (index + 1) * width, (index + 2) * width, index * width, (index + 1) * width),
    ).filter((order) => order >= 0)
    expect(outOfOrder).toEqual([])
  })
})

describe("admin console image", () => {
  test("copies the list into the runtime stage beside build/ so the default lookup finds it", () => {
    const dockerfile = readFileSync(join(import.meta.dir, "..", "Dockerfile"), "utf8")
    const runtime = dockerfile.slice(dockerfile.indexOf(" AS runtime"))
    expect(runtime).toContain("WORKDIR /app")
    expect(runtime).toContain("COPY --from=build --chown=1001:1001 /app/packages/admin-console/build ./build")
    expect(runtime).toContain("COPY --from=build --chown=1001:1001 /app/packages/admin-console/assets ./assets")
    expect(CompromisedPasswordList.ASSET_RELATIVE_PATH.replaceAll("\\", "/")).toBe(
      "assets/compromised-passwords.sha256.bin",
    )
  })
})
