import { z } from "zod"
import type { Highlight } from "@/components/release-notes/whats-new"
import bundledNotes from "./release-notes.json"

const MAX_HIGHLIGHTS = 5
const MAX_TEXT = 2000
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i

const isBundledPath = (src: string) => !URL_SCHEME.test(src) && !src.startsWith("//") && !src.includes("\\")

const MediaSchema = z
  .object({
    type: z.enum(["image", "video"]),
    src: z.string().min(1).max(512).refine(isBundledPath),
  })
  .strict()

const HighlightSchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_TEXT),
    description: z.string().trim().min(1).max(MAX_TEXT),
    media: MediaSchema.optional(),
  })
  .strict()

const ReleaseSchema = z
  .object({
    tag: z.string().trim().min(1).max(64),
    highlights: z.array(HighlightSchema).max(50),
  })
  .strict()

export const ReleaseNotesSchema = z.object({ releases: z.array(ReleaseSchema) }).strict()

export type ReleaseNotes = z.infer<typeof ReleaseNotesSchema>

export type Release = {
  tag?: string
  highlights: Highlight[]
}

const toHighlight = (item: z.infer<typeof HighlightSchema>): Highlight => ({
  title: item.title,
  description: item.description,
  media: item.media ? { ...item.media, alt: item.title } : undefined,
})

export function parseReleaseNotes(value: unknown): Release[] | undefined {
  const parsed = ReleaseNotesSchema.safeParse(value)
  if (!parsed.success) return undefined
  return parsed.data.releases.map((release) => ({
    tag: release.tag,
    highlights: release.highlights.map(toHighlight),
  }))
}

export function bundledReleases(): Release[] {
  return parseReleaseNotes(bundledNotes) ?? []
}

export function stripVersionPrefix(value: string | undefined) {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  return /^[vV]/.test(trimmed) ? trimmed.slice(1) : trimmed
}

const highlightKey = (item: Highlight) =>
  [item.title, item.description, item.media?.type ?? "", item.media?.src ?? ""].join("\n")

export function highlightsBetween(input: { releases: Release[]; current?: string; previous?: string }) {
  const tagOf = (release: Release) => stripVersionPrefix(release.tag)
  const current = stripVersionPrefix(input.current)
  const previous = stripVersionPrefix(input.previous)
  const found = current ? input.releases.findIndex((release) => tagOf(release) === current) : -1
  const from = Math.max(found, 0)
  const until = previous
    ? input.releases.findIndex((release, index) => index >= from && tagOf(release) === previous)
    : -1
  const window = input.releases.slice(from, until === -1 ? input.releases.length : until)
  return dedupe(window.flatMap((release) => release.highlights)).slice(0, MAX_HIGHLIGHTS)
}

function dedupe(items: readonly Highlight[]) {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = highlightKey(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
