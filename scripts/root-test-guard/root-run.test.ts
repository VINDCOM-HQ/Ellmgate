import { test } from "bun:test"

const guidance = [
  "bun test is refused at the repository root.",
  "Run it inside a workspace package (cd packages/<name> && bun test),",
  "run every package with bun turbo test,",
  "or name root-level suites by path (bun test ./scripts/community).",
].join(" ")

test("tests run per package, not from the repository root", () => {
  throw new Error(guidance)
})
