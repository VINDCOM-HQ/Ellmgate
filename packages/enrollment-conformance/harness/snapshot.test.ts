import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { Snapshot } from "./snapshot"

const scratch: ScratchDir[] = []

function tree(): string {
  const created = createScratchDirSync("enrollment-conformance-snapshot")
  scratch.push(created)
  const root = join(created.path, "tree")
  mkdirSync(root)
  return root
}

afterEach(() => {
  for (const created of scratch.splice(0)) removeScratchDirSync(created)
})

describe("Snapshot.capture", () => {
  it("lists files and directories sorted with sizes, relative to each root", () => {
    const root = tree()
    mkdirSync(join(root, "b", "c"), { recursive: true })
    writeFileSync(join(root, "b", "c", "x.bin"), "1234")
    writeFileSync(join(root, "a.txt"), "hi")
    const captured = Snapshot.capture([{ label: "profile", path: root, documents: false }])
    expect(captured.map((entry) => [entry.root, entry.path, entry.kind, entry.size])).toEqual([
      ["profile", "a.txt", "file", 2],
      ["profile", "b", "dir", null],
      ["profile", "b/c", "dir", null],
      ["profile", "b/c/x.bin", "file", 4],
    ])
    expect(captured.every((entry) => entry.document === null)).toBe(true)
  })

  it("keeps only allowlisted document fields and never the OS account salt", () => {
    const root = tree()
    writeFileSync(
      join(root, "machine-user-keys.json"),
      JSON.stringify({
        v: 1,
        enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
        osAccountSalt: "c2VjcmV0LXNhbHQtbmV2ZXItcHJpbnQtdGhpcy1vbmU",
      }),
    )
    writeFileSync(
      join(root, "enrollment-record.json"),
      JSON.stringify({
        v: 2,
        source: "mdm",
        signingKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "P" },
        serverProof: "secretish",
      }),
    )
    const captured = Snapshot.capture([{ label: "machine", path: root, documents: true }])
    const text = JSON.stringify(captured)
    expect(text).not.toContain("c2VjcmV0LXNhbHQ")
    expect(text).not.toContain("secretish")
    const salt = captured.find((entry) => entry.path === "machine-user-keys.json")
    expect(salt?.document).toEqual({
      v: 1,
      enrollmentId: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
      osAccountSalt: "<present>",
    })
    const record = captured.find((entry) => entry.path === "enrollment-record.json")
    expect(record?.document).toEqual({ v: 2, source: "mdm", signingKey: "<present>", serverProof: "<present>" })
  })

  it("records a missing root instead of failing", () => {
    const captured = Snapshot.capture([{ label: "gone", path: join(tree(), "missing"), documents: true }])
    expect(captured).toEqual([{ root: "gone", path: ".", kind: "missing", size: null, mode: null, document: null }])
  })

  it("marks a document that is not JSON", () => {
    const root = tree()
    writeFileSync(join(root, "broken.json"), "{")
    const [entry] = Snapshot.capture([{ label: "machine", path: root, documents: true }])
    expect(entry?.document).toBe("<unreadable>")
  })
})

describe("Snapshot.names", () => {
  it("returns the file names under one root for presence checks", () => {
    const root = tree()
    writeFileSync(join(root, "enrollment-record.json"), "{}")
    writeFileSync(join(root, "machine-user-keys.json"), "{}")
    const captured = Snapshot.capture([{ label: "machine", path: root, documents: true }])
    expect(Snapshot.names(captured, "machine")).toEqual(["enrollment-record.json", "machine-user-keys.json"])
  })
})
