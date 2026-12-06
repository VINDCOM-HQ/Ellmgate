import fuzzysort from "fuzzysort"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { joinPath, looksLikePath, parentOf, scopeQuery, stripTrailingSlash, withDriveRoot } from "./paths"

export type ChildDirectory = { name: string; absolute: string }

export type DirectorySource = {
  children: (directory: string) => Promise<readonly ChildDirectory[]>
  find: (directory: string, query: string) => Promise<readonly string[]>
}

const RESULT_CAP = 50
const FRONTIER_CAP = 12
const BRANCH_WIDTH = 4
const EXPANSION_WIDTH = 30

const distinct = <T>(values: readonly T[]) => [...new Set(values)]

export function cachedChildren(load: (directory: string) => Promise<readonly ChildDirectory[]>) {
  const memo = new Map<string, Promise<readonly ChildDirectory[]>>()
  return (directory: string) => {
    const key = stripTrailingSlash(directory)
    const known = memo.get(key)
    if (known) return known
    const pending = load(key)
    memo.set(key, pending)
    return pending
  }
}

async function bestChildren(source: DirectorySource, directory: string, needle: string, limit: number) {
  const children = await source.children(directory)
  if (!needle) return children.slice(0, limit).map((child) => child.absolute)
  return fuzzysort.go(needle, children, { key: "name", limit }).map((hit) => hit.obj.absolute)
}

async function walkSegments(source: DirectorySource, origin: string, segments: readonly string[]) {
  const step = async (frontier: readonly string[], segment: string) => {
    if (segment === "..") return frontier.map(parentOf)
    const next = await Promise.all(frontier.map((dir) => bestChildren(source, dir, segment, BRANCH_WIDTH)))
    return distinct(next.flat()).slice(0, FRONTIER_CAP)
  }
  return segments.reduce<Promise<readonly string[]>>(
    async (pending, segment) => {
      const frontier = await pending
      return frontier.length === 0 ? frontier : step(frontier, segment)
    },
    Promise.resolve([origin]),
  )
}

export async function searchDirectories(
  source: DirectorySource,
  input: { query: string; start: string | undefined; home: string | undefined },
): Promise<string[]> {
  const scope = scopeQuery(input.query, input.start, input.home)
  if (!scope) return []
  const raw = withDriveRoot(input.query)
  const relative = withDriveRoot(scope.path)

  if (!looksLikePath(input.query)) {
    const found = await source.find(scope.directory, relative)
    return found.map((path) => joinPath(scope.directory, path)).slice(0, RESULT_CAP)
  }

  const parts = relative.replace(/^\/+/, "").split("/")
  const leaf = parts.at(-1) ?? ""
  const walked = parts.slice(0, -1).filter((part) => part && part !== ".")
  const frontier = await walkSegments(source, scope.directory, walked)
  if (frontier.length === 0) return []

  const matches = distinct(
    (await Promise.all(frontier.map((dir) => bestChildren(source, dir, leaf, RESULT_CAP)))).flat(),
  )
  const anchor = raw.startsWith("~") ? [stripTrailingSlash(scope.directory)] : []
  const finish = (paths: readonly string[]) => distinct([...anchor, ...paths]).slice(0, RESULT_CAP)

  if (raw.endsWith("/") || !leaf) return finish(matches)
  const exact = matches.find((path) => fileNameOf(path).toLowerCase() === leaf.toLowerCase())
  if (!exact) return matches.slice(0, RESULT_CAP)
  const nested = await bestChildren(source, exact, "", EXPANSION_WIDTH)
  return finish([...matches, ...nested])
}
