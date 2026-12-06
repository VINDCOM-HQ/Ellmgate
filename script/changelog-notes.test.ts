import { describe, expect, test } from "bun:test"
import {
  areaOfFile,
  areasOfFiles,
  asRef,
  asTag,
  bulletFor,
  collectContributors,
  dropRevertedPairs,
  inBatches,
  isHiddenTitle,
  renderSections,
  renderThanks,
  sectionOf,
  stripTagPrefix,
  type ChangeEntry,
} from "./changelog-notes"

const team = ["ellmgate", "actions-user"]

const entry = (message: string, areas: ChangeEntry["areas"], author: string | null = null): ChangeEntry => ({
  hash: "abc1234",
  author,
  message,
  areas,
})

describe("refs", () => {
  test("prefixes versions with ellmgate-v and leaves HEAD alone", () => {
    expect(asTag("1.2.3")).toBe("ellmgate-v1.2.3")
    expect(asTag("ellmgate-v1.2.3")).toBe("ellmgate-v1.2.3")
    expect(asRef("HEAD")).toBe("HEAD")
    expect(asRef("1.0.0")).toBe("ellmgate-v1.0.0")
  })

  test("strips only the ellmgate-v prefix", () => {
    expect(stripTagPrefix("ellmgate-v0.1.0")).toBe("0.1.0")
    expect(stripTagPrefix("v1.2.5")).toBe("v1.2.5")
  })
})

describe("isHiddenTitle", () => {
  test("hides housekeeping prefixes in any case", () => {
    expect(isHiddenTitle("chore: bump")).toBe(true)
    expect(isHiddenTitle("CI: fix")).toBe(true)
    expect(isHiddenTitle("release: v1")).toBe(true)
    expect(isHiddenTitle("feat: new")).toBe(false)
    expect(isHiddenTitle("fix: tests")).toBe(false)
  })
})

describe("areas", () => {
  test("maps files to release areas with tauri before desktop", () => {
    expect(areaOfFile("packages/desktop/src-tauri/src/lib.rs")).toBe("tauri")
    expect(areaOfFile("packages/desktop/src/app.tsx")).toBe("app")
    expect(areaOfFile("packages/ellmgate-engine/src/main.rs")).toBe("core")
    expect(areaOfFile("sdks/vscode/src/extension.ts")).toBe("extensions/vscode")
    expect(areaOfFile("docs/readme.md")).toBeUndefined()
  })

  test("collects distinct areas and skips unrelated files", () => {
    expect([...areasOfFiles(["packages/desktop/ui/a.ts", "packages/desktop/ui/b.ts", "README.md"])]).toEqual(["app"])
  })

  test("picks the highest priority section", () => {
    expect(sectionOf(new Set(["sdk", "tui"]))).toBe("TUI")
    expect(sectionOf(new Set(["tauri"]))).toBe("Desktop")
    expect(sectionOf(new Set())).toBe("Core")
  })
})

describe("dropRevertedPairs", () => {
  test("removes a commit and its later revert", () => {
    const kept = dropRevertedPairs([{ message: "add x" }, { message: "keep y" }, { message: 'Revert "add x"' }])
    expect(kept.map((item) => item.message)).toEqual(["keep y"])
  })

  test("removes a revert that comes before the commit it reverts", () => {
    const kept = dropRevertedPairs([{ message: 'Revert "add x"' }, { message: "add x" }])
    expect(kept).toEqual([])
  })

  test("keeps a lone revert", () => {
    expect(dropRevertedPairs([{ message: 'Revert "old"' }])).toEqual([{ message: 'Revert "old"' }])
  })
})

describe("rendering", () => {
  test("credits only people outside the team", () => {
    expect(bulletFor("Fix it", "someone", team)).toBe("- Fix it (@someone)")
    expect(bulletFor("Fix it", "ellmgate", team)).toBe("- Fix it")
    expect(bulletFor("Fix it", null, team)).toBe("- Fix it")
  })

  test("groups summaries into ordered sections", () => {
    const entries = [entry("sdk change", new Set(["sdk"])), entry("engine change", new Set(["core"]), "guest")]
    expect(renderSections(entries, ["Sdk summary", "Engine summary"], team)).toEqual([
      "## Core",
      "- Engine summary (@guest)",
      "## SDK",
      "- Sdk summary",
    ])
  })

  test("thanks outside contributors once per title", () => {
    const contributors = collectContributors(
      [
        { login: "guest", message: "feat: one\n\nbody" },
        { login: "guest", message: "feat: one" },
        { login: "guest", message: "chore: hidden" },
        { login: "ellmgate", message: "feat: team" },
        { login: null, message: "feat: anonymous" },
      ],
      team,
    )
    expect(renderThanks(contributors)).toEqual([
      "",
      "**Thank you to 1 community contributor:**",
      "- @guest:",
      "  - feat: one",
    ])
    expect(renderThanks(new Map())).toEqual([])
  })
})

describe("inBatches", () => {
  test("splits into fixed-size groups", () => {
    expect(inBatches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(inBatches([], 3)).toEqual([])
  })
})
