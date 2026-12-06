export type CleanablePolicy = {
  readonly enabled: boolean
  readonly forbiddenCharacters: readonly string[]
}

export type LanguagePolicyStreamCleaner = {
  readonly push: (chunk: string) => string
  readonly finish: () => string
}

export const EM_DASH = "—"

export const CHARACTER_REPLACEMENTS: Readonly<Record<string, string>> = {
  "–": "-",
  "…": "...",
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
}

const NEVER_CLEANED: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r", "`"])

type CleanupRules = {
  readonly replacements: ReadonlyMap<string, string>
  readonly spacingDash: boolean
  readonly deleted: ReadonlySet<string>
}

type Mode = "lineStart" | "prose" | "inline" | "fenceOpen" | "fence"
type FenceLine = "leading" | "marker" | "trailing" | "other"

type SpacingRun = {
  readonly hasDash: boolean
  readonly hasDeleted: boolean
  readonly hasSpace: boolean
  readonly text: string
  readonly atLineStart: boolean
}

export function isCleanableCharacter(entry: string): boolean {
  return [...entry].length === 1 && !NEVER_CLEANED.has(entry)
}

function buildRules(policy: CleanablePolicy): CleanupRules | undefined {
  if (!policy.enabled) return undefined
  const cleanable = [...new Set(policy.forbiddenCharacters.filter(isCleanableCharacter))]
  if (cleanable.length === 0) return undefined
  const replacements = new Map(
    cleanable.flatMap((c) => {
      const replacement = Object.hasOwn(CHARACTER_REPLACEMENTS, c) ? CHARACTER_REPLACEMENTS[c] : undefined
      return replacement === undefined ? [] : [[c, replacement] as const]
    }),
  )
  const deleted = new Set(cleanable.filter((c) => c !== EM_DASH && !Object.hasOwn(CHARACTER_REPLACEMENTS, c)))
  return { replacements, spacingDash: cleanable.includes(EM_DASH), deleted }
}

function leadingSpaces(text: string): string {
  return /^ */.exec(text)?.[0] ?? ""
}

function resolveRun(run: SpacingRun, atLineEnd: boolean): string {
  if (!run.hasDash && !run.hasDeleted) return run.text
  const indent = run.atLineStart ? leadingSpaces(run.text) : ""
  if (run.hasDash) return `${run.atLineStart ? indent : " "}-${atLineEnd ? "" : " "}`
  if (run.atLineStart) return atLineEnd ? "" : indent
  return run.hasSpace && !atLineEnd ? " " : ""
}

function isHighSurrogate(ch: string): boolean {
  if (ch.length !== 1) return false
  const code = ch.charCodeAt(0)
  return code >= 0xd800 && code <= 0xdbff
}

function passthroughCleaner(): LanguagePolicyStreamCleaner {
  return { push: (chunk) => chunk, finish: () => "" }
}

export function createLanguagePolicyStreamCleaner(policy: CleanablePolicy): LanguagePolicyStreamCleaner {
  const rules = buildRules(policy)
  if (!rules) return passthroughCleaner()

  let mode: Mode = "lineStart"
  let held = ""
  let markerChar = ""
  let markerLen = 0
  let lineHasContent = false
  let run: SpacingRun | undefined
  let proseTicks = 0
  let inlineLen = 0
  let inlineTicks = 0
  let fenceChar = ""
  let fenceLen = 0
  let openingRun = false
  let fenceLine: FenceLine = "leading"
  let fenceLineMarkers = 0
  let pendingSurrogate = ""

  const isSpacingChar = (ch: string) => (ch === EM_DASH && rules.spacingDash) || rules.deleted.has(ch)

  const resetLineStart = () => {
    mode = "lineStart"
    held = ""
    markerChar = ""
    markerLen = 0
    lineHasContent = false
  }

  const flushRun = (atLineEnd: boolean): string => {
    if (!run) return ""
    const resolved = resolveRun(run, atLineEnd)
    run = undefined
    if (resolved.trim().length > 0) lineHasContent = true
    return resolved
  }

  const extendRun = (ch: string) => {
    const base: SpacingRun = run ?? {
      hasDash: false,
      hasDeleted: false,
      hasSpace: false,
      text: "",
      atLineStart: !lineHasContent,
    }
    run = {
      hasDash: base.hasDash || ch === EM_DASH,
      hasDeleted: base.hasDeleted || rules.deleted.has(ch),
      hasSpace: base.hasSpace || ch === " ",
      text: base.text + ch,
      atLineStart: base.atLineStart,
    }
  }

  const prose = (ch: string): string => {
    if (proseTicks > 0 && ch !== "`") {
      inlineLen = proseTicks
      inlineTicks = 0
      proseTicks = 0
      mode = "inline"
      return inline(ch)
    }
    if (ch === "`") {
      const flushed = flushRun(false)
      proseTicks += 1
      lineHasContent = true
      return `${flushed}\``
    }
    if (ch === "\n") {
      const flushed = flushRun(true)
      resetLineStart()
      return `${flushed}\n`
    }
    if (ch === "\r") return `${flushRun(true)}\r`
    if (ch === " " || isSpacingChar(ch)) {
      extendRun(ch)
      return ""
    }
    const flushed = flushRun(false)
    lineHasContent = true
    return flushed + (rules.replacements.get(ch) ?? ch)
  }

  const inline = (ch: string): string => {
    if (ch === "`") {
      inlineTicks += 1
      return ch
    }
    if (inlineTicks > 0 && inlineTicks === inlineLen) {
      inlineTicks = 0
      inlineLen = 0
      mode = "prose"
      return prose(ch)
    }
    inlineTicks = 0
    if (ch === "\n") {
      inlineLen = 0
      resetLineStart()
    }
    return ch
  }

  const replayAsProse = (text: string): string => {
    mode = "prose"
    held = ""
    markerChar = ""
    markerLen = 0
    return [...text].map((c) => step(c)).join("")
  }

  const lineStart = (ch: string): string => {
    if (markerLen === 0 && (ch === " " || ch === "\t")) {
      held += ch
      return ""
    }
    if ((ch === "`" || ch === "~") && (markerLen === 0 || ch === markerChar)) {
      held += ch
      markerChar = ch
      markerLen += 1
      if (markerLen < 3) return ""
      const opened = held
      fenceChar = markerChar
      fenceLen = markerLen
      openingRun = true
      mode = "fenceOpen"
      held = ""
      markerChar = ""
      markerLen = 0
      return opened
    }
    return replayAsProse(held + ch)
  }

  const resetFenceLine = () => {
    fenceLine = "leading"
    fenceLineMarkers = 0
  }

  const fenceOpen = (ch: string): string => {
    if (openingRun && ch === fenceChar) {
      fenceLen += 1
      return ch
    }
    openingRun = false
    if (ch === "`" && fenceChar === "`") {
      inlineLen = fenceLen
      inlineTicks = 1
      lineHasContent = true
      mode = "inline"
      return ch
    }
    if (ch === "\n") {
      mode = "fence"
      resetFenceLine()
    }
    return ch
  }

  const fence = (ch: string): string => {
    if (ch === "\n") {
      const closes = (fenceLine === "marker" || fenceLine === "trailing") && fenceLineMarkers >= fenceLen
      resetFenceLine()
      if (closes) resetLineStart()
      return ch
    }
    const blank = ch === " " || ch === "\t" || ch === "\r"
    if (fenceLine === "leading") {
      if (ch === fenceChar) {
        fenceLine = "marker"
        fenceLineMarkers = 1
      } else if (ch !== " " && ch !== "\t") {
        fenceLine = "other"
      }
    } else if (fenceLine === "marker") {
      if (ch === fenceChar) fenceLineMarkers += 1
      else fenceLine = blank ? "trailing" : "other"
    } else if (fenceLine === "trailing" && !blank) {
      fenceLine = "other"
    }
    return ch
  }

  const step = (ch: string): string => {
    if (mode === "lineStart") return lineStart(ch)
    if (mode === "prose") return prose(ch)
    if (mode === "inline") return inline(ch)
    if (mode === "fenceOpen") return fenceOpen(ch)
    return fence(ch)
  }

  const push = (chunk: string): string => {
    const points = [...(pendingSurrogate + chunk)]
    pendingSurrogate = ""
    const last = points.at(-1)
    const complete = last !== undefined && isHighSurrogate(last) ? points.slice(0, -1) : points
    if (complete.length !== points.length && last !== undefined) pendingSurrogate = last
    return complete.map((c) => step(c)).join("")
  }

  const finish = (): string => {
    const tail = pendingSurrogate.length > 0 ? step(pendingSurrogate) : ""
    pendingSurrogate = ""
    const replayed = mode === "lineStart" && held.length > 0 ? replayAsProse(held) : ""
    const flushed = mode === "prose" ? flushRun(true) : ""
    resetLineStart()
    run = undefined
    proseTicks = 0
    inlineLen = 0
    inlineTicks = 0
    return tail + replayed + flushed
  }

  return { push, finish }
}

export function cleanLanguagePolicyText(policy: CleanablePolicy, text: string): string {
  const cleaner = createLanguagePolicyStreamCleaner(policy)
  return cleaner.push(text) + cleaner.finish()
}
