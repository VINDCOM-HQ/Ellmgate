import { beforeEach } from "bun:test"

const FIRST_TEST_FILE = Symbol.for("ellmgate.admin-console.test-isolation.first-file")

type GuardedGlobal = typeof globalThis & { [FIRST_TEST_FILE]?: string }

export function sharedRegistryMessage(firstFile: string, currentFile: string): string {
  return [
    `${currentFile} is running in the same module registry as ${firstFile}.`,
    "Module mocks cannot be undone in a shared registry, so one file's mocks would leak into the next.",
    "Run the admin-console suite with `bun run test` (or `bun test --isolate`).",
  ].join(" ")
}

export function requireIsolatedTestFiles(): void {
  beforeEach(() => {
    const guarded = globalThis as GuardedGlobal
    const currentFile = Bun.main
    const firstFile = guarded[FIRST_TEST_FILE]
    if (firstFile === undefined) {
      guarded[FIRST_TEST_FILE] = currentFile
      return
    }
    if (firstFile !== currentFile) throw new Error(sharedRegistryMessage(firstFile, currentFile))
  })
}
