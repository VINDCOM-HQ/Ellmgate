import { describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../packages/platform-core/src/testing/scratch-dir"
import {
  ALLOWED_LINK_PREFIXES,
  checkReleaseNotes,
  LIMITS,
  notesPath,
  notesProblems,
  parseNotes,
  planCheck,
  SECTION_ORDER,
  textProblems,
} from "./check-release-notes.ts"

const SUMMARY = "Ellmgate 9.9.0 brings faster sign-in, clearer errors and a smaller Desktop download."

function notes(sections: Record<string, readonly string[]>, summary: string = SUMMARY): string {
  const body = Object.entries(sections).map(
    ([heading, bullets]) => `### ${heading}\n\n${bullets.map((bullet) => `- ${bullet}`).join("\n")}\n`,
  )
  return `${summary}\n\n${body.join("\n")}`
}

const VALID = notes({
  Highlights: ["Desktop opens a new chat at start-up."],
  Added: [
    "The terminal client switches agents with Tab.",
    "See the [Desktop guide](https://docs.ellmgate.ai/desktop/) for the new sidebar.",
  ],
  Fixed: ["Stop ends a running command and its child processes."],
  Security: ["Files are checked against `SHA256SUMS` and SHA-256 hashes before install."],
  "Known limitations": ["Packages for macOS are not published yet."],
})

describe("notesProblems", () => {
  it("accepts notes with a summary and sections in the fixed order", () => {
    expect(notesProblems(VALID)).toEqual([])
  })

  it("accepts every section in order and Windows line endings", () => {
    const all = notes(Object.fromEntries(SECTION_ORDER.map((heading) => [heading, [`${heading} has one bullet.`]])))
    expect(notesProblems(all)).toEqual([])
    expect(notesProblems(VALID.replace(/\n/g, "\r\n"))).toEqual([])
  })

  it("requires Highlights first and refuses other headings, duplicates and the wrong order", () => {
    expect(notesProblems(notes({ Added: ["Something new was added."] }))).toContain(
      "the first section must be Highlights",
    )
    expect(notesProblems(notes({ Highlights: ["A highlight here."], Misc: ["Other things."] }))).toEqual([
      "line 7: a section heading must be one of: Highlights, Added, Changed, Fixed, Security, Known limitations",
    ])
    expect(
      notesProblems(notes({ Highlights: ["A highlight here."], Fixed: ["A fix here."], Added: ["An addition here."] })),
    ).toEqual(["line 11: Added is out of order; use Highlights, Added, Changed, Fixed, Security, Known limitations"])
    const twice = `${notes({ Highlights: ["A highlight here."], Added: ["An addition here."] })}\n### Added\n\n- Another addition.\n`
    expect(notesProblems(twice)).toEqual(["line 11: Added appears more than once"])
    expect(notesProblems(`${SUMMARY}\n`)).toEqual(["the first section must be Highlights"])
  })

  it("refuses headings at other levels, nested or starred bullets and loose text", () => {
    const text = [
      SUMMARY,
      "",
      "## Highlights",
      "",
      "### Highlights",
      "",
      "- A highlight here.",
      "  - A nested bullet.",
      "* A starred bullet.",
      "1. A numbered item.",
      "Loose prose under a section.",
      "",
    ].join("\n")
    expect(notesProblems(text)).toEqual([
      'line 3: only level-3 section headings ("### Added") are allowed',
      "line 8: indented lines and nested bullets are not allowed",
      'line 9: bullets start with "- "',
      'line 10: bullets start with "- "',
      'line 11: expected a bullet ("- text"), a "### Section" heading or one blank line',
    ])
  })

  it("needs a one-line summary paragraph before the sections", () => {
    expect(notesProblems(notes({ Highlights: ["A highlight here."] }, `${SUMMARY}\nA second line.`))).toContain(
      "line 2: the summary is one paragraph on one line, followed by a blank line",
    )
    const headingFirst = "### Highlights\n\n- A highlight here.\n"
    expect(notesProblems(headingFirst)).toEqual([
      "line 1: the first line must be the summary paragraph, not a heading or list",
      "line 1: the summary needs at least 40 characters",
      "line 1: the summary must start with a capital letter",
      "line 1: the summary must end with a full stop",
    ])
    expect(notesProblems(notes({ Highlights: ["A highlight here."] }, "too short"))).toEqual([
      "line 1: the summary needs at least 40 characters",
      "line 1: the summary must start with a capital letter",
      "line 1: the summary must end with a full stop",
    ])
  })

  it("keeps blank lines, whitespace and the final newline consistent", () => {
    expect(notesProblems(VALID.trimEnd())).toContain("line 22: the file must end with exactly one newline")
    expect(notesProblems(`${VALID}\n`)).toContain("line 23: the file must end with exactly one newline")
    expect(notesProblems(VALID.replace("### Added\n\n", "### Added\n"))).toContain(
      "line 8: leave one blank line between a heading and its bullets",
    )
    expect(notesProblems(VALID.replace("### Added", "\n### Added"))).toContain("line 7: two blank lines in a row")
    expect(notesProblems(VALID.replace("with Tab.", "with Tab. "))).toContain("line 9: trailing whitespace")
    const split = VALID.replace("with Tab.\n", "with Tab.\n\n")
    expect(notesProblems(split)).toContain("line 11: a section's bullets are one list with no blank lines between them")
  })

  it("enforces the bullet form and the length limits", () => {
    expect(notesProblems(notes({ Highlights: ["lower case start."] }))).toEqual([
      "line 5: a bullet must start with a capital letter, a digit or a code span",
    ])
    expect(notesProblems(notes({ Highlights: ["No full stop here"] }))).toEqual([
      "line 5: a bullet must end with a full stop",
    ])
    expect(notesProblems(notes({ Highlights: ["Short."] }))).toEqual([
      `line 5: a bullet needs at least ${LIMITS.bulletMin} characters`,
    ])
    expect(notesProblems(notes({ Highlights: [`${"A".repeat(LIMITS.bulletMax)}.`] }))).toEqual([
      `line 5: a bullet is longer than ${LIMITS.bulletMax} characters`,
    ])
    const many = Array.from({ length: LIMITS.highlightsMax + 1 }, (_, index) => `Highlight number ${index}.`)
    expect(notesProblems(notes({ Highlights: many }))).toEqual([
      `line 3: Highlights has more than ${LIMITS.highlightsMax} bullets`,
    ])
    const full = Array.from({ length: LIMITS.sectionMax }, (_, index) => `Change number ${index}.`)
    const crowded = notes({ Highlights: ["One highlight."], Added: full, Changed: full, Fixed: full })
    expect(notesProblems(crowded)).toEqual([
      `the notes have ${1 + 3 * LIMITS.sectionMax} bullets; keep them to ${LIMITS.totalBullets} or fewer`,
    ])
    const tooMany = Array.from({ length: LIMITS.sectionMax + 1 }, (_, index) => `Change number ${index}.`)
    expect(notesProblems(notes({ Highlights: ["One highlight."], Added: tooMany }))).toEqual([
      `line 7: a section has more than ${LIMITS.sectionMax} bullets`,
    ])
    expect(notesProblems(`${"x".repeat(LIMITS.fileChars + 1)}\n`)).toEqual([
      `the file is ${LIMITS.fileChars + 2} characters; keep release notes under ${LIMITS.fileChars}`,
    ])
  })

  it("refuses an empty section", () => {
    const text = `${SUMMARY}\n\n### Highlights\n\n- A highlight here.\n\n### Added\n`
    expect(notesProblems(text)).toEqual([
      "line 7: a section needs at least one bullet; leave out a section that has none",
    ])
  })
})

describe("textProblems", () => {
  it("allows links only to the public documentation and the public repository", () => {
    for (const prefix of ALLOWED_LINK_PREFIXES) {
      expect(textProblems(`See [this page](${prefix}path).`)).toEqual([])
      expect(textProblems(`See ${prefix}path for details.`)).toEqual([])
    }
    expect(textProblems("See [the site](https://example.com/x).")).toEqual([
      'links only to https://docs.ellmgate.ai/ or https://github.com/VINDCOM-HQ/ellmgate/; refused "https://example.com/x"',
    ])
    expect(textProblems("See http://docs.ellmgate.ai/x.")[0]).toContain('refused "http://docs.ellmgate.ai/x."')
    expect(textProblems("See [notes](../notes.md).")[0]).toContain('refused "../notes.md"')
    expect(textProblems("See [notes](#section).")[0]).toContain('refused "#section"')
    expect(textProblems("See https://github.com/example-org/other/pulls.")).toEqual([
      'links only to https://docs.ellmgate.ai/ or https://github.com/VINDCOM-HQ/ellmgate/; refused "https://github.com/example-org/other/pulls."',
    ])
    expect(textProblems("See https://github.com/VINDCOM-HQ/ellmgate for the code.")[0]).toContain(
      'refused "https://github.com/VINDCOM-HQ/ellmgate"',
    )
    expect(textProblems("Mail [us](mailto:someone@example.com).")).toContain("links with a scheme other than https")
    expect(textProblems("Visit www.example.com today.")).toEqual([
      "names a bare www host; link with https:// to an allowed site",
    ])
    expect(textProblems("Read [the guide][guide] first.")).toEqual([
      "uses a reference-style link; write [text](https://...) inline",
    ])
  })

  it("refuses commit hashes, issue numbers, mentions and ticket ids", () => {
    expect(textProblems("Fixed in 3ad3752d.")).toEqual(["contains what looks like a commit hash"])
    expect(textProblems("Fixed in #81.")).toEqual(["references an issue or pull request number"])
    expect(textProblems("Thanks to @someone for this.")).toEqual(["mentions a GitHub user or team"])
    expect(textProblems("Tracked as ABC-123.")).toEqual(["names a ticket or work-item id (ABC-123)"])
  })

  it("keeps ordinary technical words, versions and package names", () => {
    expect(textProblems("Hashes use SHA-256, AES-256 and UTF-8 text, and CVE-2026-1234 is fixed.")).toEqual([])
    expect(textProblems("The `@ellmgate-ai/sdk` package and support@example.invalid are fine.")).toEqual([])
    expect(textProblems("Version 1.1.0 adds 25 checks and the Ed25519 key.")).toEqual([])
    expect(textProblems("Added and defaced words are not hashes.")).toEqual([])
  })

  it("refuses HTML, images and control characters", () => {
    expect(textProblems("A <b>bold</b> claim.")).toEqual(["contains HTML or an autolink; use plain Markdown"])
    expect(textProblems("A picture ![alt](https://docs.ellmgate.ai/x.png).")).toEqual([
      "contains an image; release notes are text only",
    ])
    expect(textProblems("A tab\there.")).toEqual(["contains a tab or control character"])
    expect(textProblems("A C1 control\u0085 here.")).toEqual(["contains a tab or control character"])
  })

  it("refuses zero-width, bidi override, private-use and unpaired surrogate characters", () => {
    const invisible = (code: string) => `contains an invisible, private-use or unpaired surrogate character (U+${code})`
    expect(textProblems("Enter\u200dprise support is here.")).toEqual([invisible("200D")])
    expect(textProblems("Zero\u200bwidth space here.")).toEqual([invisible("200B")])
    expect(textProblems("Reversed \u202eesirpretne\u202c text.")).toEqual([invisible("202E")])
    expect(textProblems("Isolated \u2066text\u2069 here.")).toEqual([invisible("2066")])
    expect(textProblems("Soft\u00adhyphen here.")).toEqual([invisible("00AD")])
    expect(textProblems("Private \ue000 glyph.")).toEqual([invisible("E000")])
    expect(textProblems("Broken \ud800 pair.")).toEqual([invisible("D800")])
  })

  it("refuses look-alike letters and anything outside the typographic character set", () => {
    const outside = (code: string) =>
      `contains a character outside the release notes character set (U+${code}); use plain letters and common punctuation`
    expect(textProblems("The \u0435nterprise edition.")).toEqual([outside("0435")])
    expect(textProblems("The \u0395nterprise edition.")).toEqual([outside("0395")])
    expect(textProblems("Fullwidth \uff25nterprise.")).toEqual([outside("FF25")])
    expect(textProblems("A non\u00a0breaking space.")).toEqual([outside("00A0")])
    expect(textProblems("An emoji \u{1f600} here.")).toEqual([outside("1F600")])
  })

  it("keeps accented Latin letters and common typographic punctuation", () => {
    expect(
      textProblems(
        "Caf\u00e9 users \u2014 and na\u00efve ones \u2013 get \u201cquotes\u201d, \u2018apostrophes\u2019, \u2026 and 2 \u00d7 faster \u2192 results \u2264 5 \u00b0C \u00a9 \u2122.",
      ),
    ).toEqual([])
  })
})

describe("parseNotes", () => {
  it("records the line of every heading and bullet", () => {
    const parsed = parseNotes(VALID)
    expect(parsed.problems).toEqual([])
    expect(parsed.notes.summary).toBe(SUMMARY)
    expect(parsed.notes.sections.map((section) => [section.heading, section.line])).toEqual([
      ["Highlights", 3],
      ["Added", 7],
      ["Fixed", 12],
      ["Security", 16],
      ["Known limitations", 20],
    ])
    expect(parsed.notes.sections[1]?.bullets.map((bullet) => bullet.line)).toEqual([9, 10])
  })
})

describe("planCheck", () => {
  const base = { product: "1.1.0", channel: "dev", present: ["1.0.0.md", "1.1.0.md"] }

  it("checks every notes file and needs none on the dev and beta channels", () => {
    expect(planCheck({ ...base, requested: undefined })).toEqual({ versions: ["1.0.0", "1.1.0"], problems: [] })
    expect(planCheck({ ...base, requested: undefined, present: [] })).toEqual({ versions: [], problems: [] })
    expect(planCheck({ ...base, channel: "beta", requested: undefined, present: [] }).problems).toEqual([])
  })

  it("requires the product's notes on the stable channel", () => {
    expect(planCheck({ ...base, channel: "stable", requested: undefined, present: ["1.0.0.md"] })).toEqual({
      versions: ["1.0.0"],
      problems: ["release/notes/1.1.0.md is missing; release/version.json is on the stable channel"],
    })
  })

  it("requires the requested version's notes and checks only that file", () => {
    expect(planCheck({ ...base, requested: "1.0.0" })).toEqual({ versions: ["1.0.0"], problems: [] })
    expect(planCheck({ ...base, requested: "2.0.0-rc.1" })).toEqual({
      versions: [],
      problems: ["release/notes/2.0.0-rc.1.md is missing; every public release needs reviewed notes"],
    })
    expect(planCheck({ ...base, requested: "1.1" }).problems).toEqual([
      'version "1.1" must be a SemVer version without build metadata, such as 1.1.0',
    ])
    expect(planCheck({ ...base, requested: "1.1.0+build.5" }).problems[0]).toContain("without build metadata")
  })

  it("refuses files that are not named for a version", () => {
    expect(planCheck({ ...base, requested: undefined, present: ["1.1.0.md", "draft.md", "1.2.0.txt"] })).toEqual({
      versions: ["1.1.0"],
      problems: [
        "release/notes/draft.md: name a notes file <version>.md, such as 1.1.0.md",
        "release/notes/1.2.0.txt: name a notes file <version>.md, such as 1.1.0.md",
      ],
    })
  })
})

describe("checkReleaseNotes", () => {
  function tree(channel: string, files: Record<string, string>) {
    const scratch = createScratchDirSync("release-notes")
    mkdirSync(path.join(scratch.path, "release", "notes"), { recursive: true })
    writeFileSync(
      path.join(scratch.path, "release", "version.json"),
      JSON.stringify({
        product: "9.9.0",
        channel,
        api: { version: 1, revision: 1 },
        clientApi: { min: 1, max: 1 },
        provisioningFormat: 2,
      }),
    )
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(scratch.path, notesPath(name)), text)
    return scratch
  }

  it("passes stable notes that meet the format and fails when they are missing or malformed", async () => {
    const good = tree("stable", { "9.9.0": VALID })
    try {
      expect(await checkReleaseNotes(good.path, undefined)).toEqual({
        checked: ["release/notes/9.9.0.md"],
        problems: [],
      })
      expect(await checkReleaseNotes(good.path, "9.9.0")).toEqual({ checked: ["release/notes/9.9.0.md"], problems: [] })
    } finally {
      removeScratchDirSync(good)
    }
    const missing = tree("stable", {})
    try {
      expect((await checkReleaseNotes(missing.path, undefined)).problems).toEqual([
        "release/notes/9.9.0.md is missing; release/version.json is on the stable channel",
      ])
    } finally {
      removeScratchDirSync(missing)
    }
    const bad = tree("dev", { "9.9.0": VALID.replace("### Fixed", "### Bugs") })
    try {
      expect((await checkReleaseNotes(bad.path, undefined)).problems).toEqual([
        "release/notes/9.9.0.md: line 12: a section heading must be one of: Highlights, Added, Changed, Fixed, Security, Known limitations",
      ])
    } finally {
      removeScratchDirSync(bad)
    }
  })

  it("passes the notes committed in this repository", async () => {
    const result = await checkReleaseNotes(path.join(import.meta.dir, ".."), undefined)
    expect(result.problems).toEqual([])
  })
})
