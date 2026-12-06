import { afterEach, describe, expect, it } from "bun:test"
import { parseAddedLines, parseRawDiff, unquotePath } from "./blobs"
import { rangeScanSet, stagedScanSet, treeScanSet } from "./sources"
import { joinParts } from "./testing/helpers"
import { createTempRepo, type TempRepo } from "./testing/temp-repo.test-support"

const repos: TempRepo[] = []

afterEach(() => {
  for (const repo of repos.splice(0)) repo.dispose()
})

function repo(): TempRepo {
  const created = createTempRepo()
  repos.push(created)
  return created
}

function text(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes ?? new Uint8Array())
}

describe("staged scan set", () => {
  it("reads the staged blob, not the working tree, under partial staging", () => {
    const temp = repo()
    temp.write("src/a.ts", "const a = 1\n")
    temp.git(["add", "src/a.ts"])
    temp.commit("chore: init")
    temp.write("src/a.ts", "const a = 1\nconst staged = 2\n")
    temp.git(["add", "src/a.ts"])
    temp.write("src/a.ts", "const a = 1\nconst staged = 2\n// only in the working tree\n")
    const set = stagedScanSet(temp.path)
    const [file] = set.files
    expect(file?.path).toBe("src/a.ts")
    expect(text(file?.bytes)).toBe("const a = 1\nconst staged = 2\n")
    expect([...(file?.addedLines ?? [])]).toEqual([2])
    expect(file?.status).toBe("modified")
  })

  it("works before the first commit and ignores unstaged new files", () => {
    const temp = repo()
    temp.write("README.md", "hello\n")
    temp.write("notes.txt", "unstaged\n")
    temp.git(["add", "README.md"])
    const set = stagedScanSet(temp.path)
    expect(set.files.map((file) => file.path)).toEqual(["README.md"])
    expect(set.files[0]?.status).toBe("added")
  })

  it("marks files under .community-exclude and editions excludes as internal", () => {
    const temp = repo()
    const enterpriseRoot = joinParts("e", "e")
    temp.write(
      "editions.json",
      JSON.stringify({ enterpriseRoot, communityExport: { excludePaths: [enterpriseRoot] }, enterprise: [] }),
    )
    temp.write("internal/.community-exclude", "")
    temp.write("internal/a.md", "x\n")
    temp.write(`${enterpriseRoot}/a.ts`, "x\n")
    temp.write("src/a.ts", "x\n")
    temp.git(["add", "."])
    const set = stagedScanSet(temp.path)
    const community = Object.fromEntries(set.files.map((file) => [file.path, file.community]))
    expect(community).toMatchObject({ "src/a.ts": true, [`${enterpriseRoot}/a.ts`]: false, "internal/a.md": false })
  })
})

describe("commit and tree scan sets", () => {
  it("diffs a commit against its parent and lists a whole tree", () => {
    const temp = repo()
    temp.write("a.txt", "one\n")
    temp.git(["add", "."])
    const first = temp.commit("chore: one")
    temp.write("a.txt", "one\ntwo\n")
    temp.write("b.txt", "new\n")
    temp.git(["add", "."])
    const second = temp.commit("chore: two")
    const range = rangeScanSet(temp.path, first, second)
    expect(range.files.map((file) => [file.path, [...(file.addedLines ?? [])]])).toEqual([
      ["a.txt", [2]],
      ["b.txt", [1]],
    ])
    const tree = treeScanSet(temp.path, "HEAD")
    expect(tree.files.map((file) => file.path)).toEqual(["a.txt", "b.txt"])
    expect(tree.files.every((file) => file.addedLines === null)).toBe(true)
  })
})

describe("diff parsing", () => {
  it("parses raw diff records including renames", () => {
    const raw = [
      ":000000 100644 0000000 1111111 A",
      "new.ts",
      ":100644 100644 2222222 3333333 R090",
      "old.ts",
      "moved.ts",
      ":100644 000000 4444444 0000000 D",
      "gone.ts",
      "",
    ].join("\0")
    expect(parseRawDiff(raw).map((change) => [change.path, change.status])).toEqual([
      ["new.ts", "added"],
      ["moved.ts", "renamed"],
    ])
  })

  it("maps hunks to added line numbers", () => {
    const patch = ["+++ b/a.ts", "@@ -1,0 +2,2 @@", "+x", "+y", "@@ -9 +12 @@", "+z", "+++ /dev/null"].join("\n")
    expect([...(parseAddedLines(patch).get("a.ts") ?? [])]).toEqual([2, 3, 12])
  })

  it("unquotes C-style quoted paths", () => {
    expect(unquotePath('"b/odd\\"name\\303\\251.ts"')).toBe('b/odd"nameé.ts')
    expect(unquotePath("plain.ts")).toBe("plain.ts")
  })
})
