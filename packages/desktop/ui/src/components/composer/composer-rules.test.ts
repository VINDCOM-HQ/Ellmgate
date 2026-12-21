import { describe, expect, test } from "bun:test"
import type { DraftParts } from "@/context/composer/composer-draft"
import {
  applyVoiceNote,
  detectPopoverTrigger,
  hasOnlyEmptyText,
  historyKeyAllowed,
  improveShown,
  mentionStart,
  orderedTabPaths,
  primaryAction,
  sessionTopLevel,
  workspaceLabel,
} from "./composer-rules"

describe("detectPopoverTrigger", () => {
  test("opens mentions for an @ word before the caret", () => {
    expect(detectPopoverTrigger("look at @src/ma", 15)).toEqual({ kind: "at", query: "src/ma" })
    expect(detectPopoverTrigger("look @x and more", 16)).toBeUndefined()
  })

  test("leaves an email address as text while accepting a mention after punctuation", () => {
    const email = "Reply to alguém+team@example.org"
    expect(detectPopoverTrigger(email, email.length)).toBeUndefined()
    expect(mentionStart(email, email.length)).toBeUndefined()
    expect(detectPopoverTrigger("(@src", 5)).toEqual({ kind: "at", query: "src" })
    expect(mentionStart("(@src", 5)).toBe(1)
  })

  test("reads backslashes in an @ path as folder separators", () => {
    expect(detectPopoverTrigger("@packages\\desktop\\package.json", 30)).toEqual({
      kind: "at",
      query: "packages/desktop/package.json",
    })
  })

  test("opens commands only when the whole text is a single slash word", () => {
    expect(detectPopoverTrigger("/rev", 4)).toEqual({ kind: "slash", query: "rev" })
    expect(detectPopoverTrigger("/review now", 11)).toBeUndefined()
    expect(detectPopoverTrigger("", 0)).toBeUndefined()
  })

  test("mentionStart returns the @ index before the caret", () => {
    expect(mentionStart("hi @fo", 6)).toBe(3)
    expect(mentionStart("hi fo", 5)).toBeUndefined()
  })
})

describe("historyKeyAllowed", () => {
  const base = { caret: 0, text: "", length: 0, browsing: false }

  test("always allows navigation from an empty prompt", () => {
    expect(historyKeyAllowed({ ...base, direction: "up" })).toBe(true)
    expect(historyKeyAllowed({ ...base, direction: "down", text: "x", length: 1, caret: 1 })).toBe(true)
  })

  test("single-line drafts navigate from any caret position", () => {
    expect(historyKeyAllowed({ direction: "up", caret: 2, text: "hello", length: 5, browsing: false })).toBe(true)
  })

  test("multi-line drafts need the caret at the matching edge", () => {
    const draft = { text: "a\nb", length: 3, browsing: false }
    expect(historyKeyAllowed({ ...draft, direction: "up", caret: 1 })).toBe(false)
    expect(historyKeyAllowed({ ...draft, direction: "up", caret: 0 })).toBe(true)
    expect(historyKeyAllowed({ ...draft, direction: "down", caret: 3 })).toBe(true)
    expect(historyKeyAllowed({ ...draft, direction: "down", caret: 0 })).toBe(false)
  })

  test("while browsing either edge allows both directions", () => {
    const entry = { text: "one two", length: 7, browsing: true }
    expect(historyKeyAllowed({ ...entry, direction: "up", caret: 7 })).toBe(true)
    expect(historyKeyAllowed({ ...entry, direction: "down", caret: 0 })).toBe(true)
    expect(historyKeyAllowed({ ...entry, direction: "up", caret: 3 })).toBe(false)
  })
})

describe("workspaceLabel", () => {
  test("trims trailing slashes and names the last segment", () => {
    expect(workspaceLabel("/home/me/proj/", "/home/me")).toEqual({
      path: "/home/me/proj",
      chatOnly: false,
      resolving: false,
      name: "proj",
    })
  })

  test("treats root and home as chat-only", () => {
    expect(workspaceLabel("/", "/home/me").chatOnly).toBe(true)
    expect(workspaceLabel("/home/me", "/home/me/").chatOnly).toBe(true)
  })

  test("treats a folder the engine has not reported yet as resolving, not chat-only", () => {
    expect(workspaceLabel(undefined, undefined)).toMatchObject({ chatOnly: false, resolving: true })
    expect(workspaceLabel("", "/home/me")).toMatchObject({ chatOnly: false, resolving: true })
  })
})

describe("orderedTabPaths", () => {
  test("puts the active tab first, skips non-file tabs and removes duplicates", () => {
    const pathOf = (tab: string) => (tab.startsWith("file:") ? tab.slice(5) : undefined)
    expect(orderedTabPaths(["file:a", "review", "file:b", "file:a"], "file:b", pathOf)).toEqual(["b", "a"])
    expect(orderedTabPaths(["file:a"], undefined, pathOf)).toEqual(["a"])
  })
})

describe("applyVoiceNote", () => {
  const draft: DraftParts = [{ type: "text", content: "hello", start: 0, end: 5 }]

  test("ignores an empty note", () => {
    expect(applyVoiceNote(draft, { transcript: "  " }, () => "id")).toBeUndefined()
  })

  test("appends transcript text and an audio clip", () => {
    const next = applyVoiceNote(
      draft,
      { transcript: "world", audio: { filename: "n.webm", mime: "audio/webm", dataUrl: "data:a" } },
      () => "clip",
    )
    expect(next).toEqual([
      { type: "text", content: "hello world", start: 0, end: 11 },
      { type: "media", id: "clip", filename: "n.webm", mime: "audio/webm", dataUrl: "data:a" },
    ])
  })

  test("audio without transcript keeps the text untouched", () => {
    const next = applyVoiceNote(draft, { transcript: "", audio: { filename: "f", mime: "m", dataUrl: "d" } }, () => "x")
    expect(next?.[0]).toBe(draft[0])
  })
})

describe("hasOnlyEmptyText", () => {
  test("detects prompts with nothing but blank text", () => {
    expect(hasOnlyEmptyText([{ type: "text", content: " \u200B ", start: 0, end: 3 }])).toBe(true)
    expect(hasOnlyEmptyText([{ type: "file", path: "a", content: "@a", start: 0, end: 2 }])).toBe(false)
    expect(hasOnlyEmptyText([{ type: "text", content: "x", start: 0, end: 1 }])).toBe(false)
  })
})

describe("improveShown", () => {
  const offering = { improvementOffered: true }
  const idle = { mode: "normal", working: false, agent: offering, topLevel: true, loopRunning: false } as const

  test("offers Improve for an idle plain prompt in a top-level chat when the agent offers the loop", () => {
    expect(improveShown(idle)).toBe(true)
  })

  test("hides Improve when the agent does not offer the loop or says nothing", () => {
    expect(improveShown({ ...idle, agent: { improvementOffered: false } })).toBe(false)
    expect(improveShown({ ...idle, agent: {} })).toBe(false)
    expect(improveShown({ ...idle, agent: undefined })).toBe(false)
  })

  test("hides Improve in shell mode and while the agent works", () => {
    expect(improveShown({ ...idle, mode: "shell" })).toBe(false)
    expect(improveShown({ ...idle, working: true })).toBe(false)
  })

  test("hides Improve in a sub-agent's session", () => {
    expect(improveShown({ ...idle, topLevel: false })).toBe(false)
  })

  test("hides Improve while an improvement loop runs in the chat", () => {
    expect(improveShown({ ...idle, loopRunning: true })).toBe(false)
  })
})

describe("sessionTopLevel", () => {
  test("reads a new chat and a loaded chat without a parent as top-level", () => {
    expect(sessionTopLevel(undefined, undefined)).toBe(true)
    expect(sessionTopLevel("sn_root", {})).toBe(true)
  })

  test("reads a sub-agent's session, or one not loaded yet, as not top-level", () => {
    expect(sessionTopLevel("sn_child", { parentId: "sn_root" })).toBe(false)
    expect(sessionTopLevel("sn_unknown", undefined)).toBe(false)
  })
})

describe("primaryAction", () => {
  test("stops the reply while the agent works, even with a follow-up typed", () => {
    expect(primaryAction({ working: true })).toEqual({ kind: "stop", type: "button" })
  })

  test("submits the prompt when the agent is idle", () => {
    expect(primaryAction({ working: false })).toEqual({ kind: "send", type: "submit" })
  })
})
