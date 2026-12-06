import { describe, expect, test } from "bun:test"
import { cachedChildren, searchDirectories, type ChildDirectory, type DirectorySource } from "./search"

const tree: Record<string, string[]> = {
  "/home/me": ["dev", "docs", "music"],
  "/home/me/dev": ["app", "api"],
  "/home/me/dev/app": ["src"],
  "/home": ["me"],
}

function source(found: readonly string[] = []) {
  const finds: Array<[string, string]> = []
  const children = async (directory: string): Promise<ChildDirectory[]> =>
    (tree[directory] ?? []).map((name) => ({ name, absolute: `${directory}/${name}` }))
  const value: DirectorySource = {
    children,
    find: async (directory, query) => {
      finds.push([directory, query])
      return found
    },
  }
  return { value, finds }
}

const run = (query: string, found: readonly string[] = []) => {
  const fixture = source(found)
  return searchDirectories(fixture.value, { query, start: "/home/me", home: "/home/me" }).then((paths) => ({
    paths,
    finds: fixture.finds,
  }))
}

describe("searchDirectories", () => {
  test("needs a starting directory", async () => {
    const fixture = source()
    expect(await searchDirectories(fixture.value, { query: "x", start: undefined, home: undefined })).toEqual([])
  })

  test("delegates plain names to the server search", async () => {
    const { paths, finds } = await run("app", ["dev/app", "other/app/"])
    expect(finds).toEqual([["/home/me", "app"]])
    expect(paths).toEqual(["/home/me/dev/app", "/home/me/other/app"])
  })

  test("walks path segments and fuzzy matches the last one", async () => {
    const { paths } = await run("dev/a")
    expect(paths).toContain("/home/me/dev/app")
    expect(paths).toContain("/home/me/dev/api")
  })

  test("anchors tilde queries at home", async () => {
    const { paths } = await run("~/")
    expect(paths[0]).toBe("/home/me")
    expect(paths).toContain("/home/me/dev")
  })

  test("expands an exact match with its children", async () => {
    const { paths } = await run("dev/app")
    expect(paths).toEqual(["/home/me/dev/app", "/home/me/dev/app/src"])
  })

  test("supports climbing with ..", async () => {
    const { paths } = await run("../")
    expect(paths).toEqual(["/home/me"])
  })

  test("returns nothing when an intermediate segment matches nothing", async () => {
    const { paths } = await run("nothing/here")
    expect(paths).toEqual([])
  })
})

describe("cachedChildren", () => {
  test("loads each directory once regardless of trailing slashes", async () => {
    const loads: string[] = []
    const children = cachedChildren(async (directory) => {
      loads.push(directory)
      return []
    })
    await children("/a/")
    await children("/a")
    expect(loads).toEqual(["/a"])
  })
})
