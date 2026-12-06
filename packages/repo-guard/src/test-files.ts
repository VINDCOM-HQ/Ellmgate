export const TEST_FILE_SUFFIXES = [
  ".test.ts",
  ".test.tsx",
  ".test.js",
  ".test.mjs",
  ".spec.ts",
  ".e2e.ts",
  ".test-support.ts",
  "_tests.rs",
  "_test.rs",
] as const

export const TEST_DIRECTORIES = ["test", "tests", "e2e", "__tests__", "test-support"] as const

const DIRECTORY_NAMES: ReadonlySet<string> = new Set(TEST_DIRECTORIES)

export function semgrepTestExcludes(): string {
  return [...TEST_FILE_SUFFIXES.map((suffix) => `*${suffix}`), ...TEST_DIRECTORIES].join(" ")
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

function pathSegments(path: string): readonly string[] | null {
  if (CONTROL_CHARACTER.test(path)) return null
  const segments = path.replaceAll("\\", "/").replace(/^\.\//, "").split("/")
  return segments.some((segment) => segment === "" || segment === "." || segment === "..") ? null : segments
}

export function isTestFile(path: string): boolean {
  const segments = pathSegments(path)
  if (segments === null) return false
  const name = segments[segments.length - 1] ?? ""
  if (TEST_FILE_SUFFIXES.some((suffix) => name.length > suffix.length && name.endsWith(suffix))) return true
  return segments.slice(0, -1).some((segment) => DIRECTORY_NAMES.has(segment))
}
