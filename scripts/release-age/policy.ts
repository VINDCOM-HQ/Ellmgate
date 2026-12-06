import { z } from "zod"
import type { Entry, EntryKind } from "./entries.ts"

export const MINIMUM_AGE_DAYS = 14
const DAY_MS = 86_400_000
export const UPSTREAM_YANKED = "UPSTREAM-YANKED"

const ExceptionSchema = z
  .object({
    kind: z.enum(["npm", "crate", "action", "image", "tool", "provider", "unverified"]),
    name: z.string().min(1),
    version: z.string().min(1),
    advisory: z
      .string()
      .regex(/^(GHSA(-[23456789cfghjmpqrvwx]{4}){3}|CVE-\d{4}-\d{4,}|RUSTSEC-\d{4}-\d{4}|UPSTREAM-YANKED)$/),
    reason: z.string().min(20),
    fixes: z
      .object({ name: z.string().min(1), version: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict()

export const ExceptionsSchema = z.array(ExceptionSchema)

export type ReleaseAgeException = z.infer<typeof ExceptionSchema>

export type Verdict =
  | { entry: Entry; status: "old_enough"; releasedAt: Date }
  | { entry: Entry; status: "too_new"; releasedAt: Date; ageDays: number }
  | { entry: Entry; status: "zero_day_exception"; advisory: string }
  | { entry: Entry; status: "unknown_release_date" }

export function parseExceptions(text: string): ReleaseAgeException[] {
  return ExceptionsSchema.parse(JSON.parse(text))
}

export function findException(entry: Entry, exceptions: ReleaseAgeException[]): ReleaseAgeException | undefined {
  return exceptions.find(
    (item) => item.kind === entry.kind && item.name === entry.name && item.version === entry.version,
  )
}

export function judge(entry: Entry, releasedAt: Date | null, now: Date, exceptions: ReleaseAgeException[]): Verdict {
  const exception = findException(entry, exceptions)
  if (releasedAt === null) {
    return exception
      ? { entry, status: "zero_day_exception", advisory: exception.advisory }
      : { entry, status: "unknown_release_date" }
  }
  const ageDays = Math.floor((now.getTime() - releasedAt.getTime()) / DAY_MS)
  if (ageDays >= MINIMUM_AGE_DAYS) return { entry, status: "old_enough", releasedAt }
  if (exception) return { entry, status: "zero_day_exception", advisory: exception.advisory }
  return { entry, status: "too_new", releasedAt, ageDays }
}

export function isFailure(verdict: Verdict): boolean {
  return verdict.status === "too_new" || verdict.status === "unknown_release_date"
}

export function describe(verdict: Verdict): string {
  const { kind, name, version, file } = verdict.entry
  const label = `${kind} ${name}@${version} (${file})`
  switch (verdict.status) {
    case "old_enough":
      return `ok        ${label} released ${verdict.releasedAt.toISOString().slice(0, 10)}`
    case "too_new":
      return `TOO NEW   ${label} released ${verdict.releasedAt.toISOString().slice(0, 10)}, ${verdict.ageDays} days old; releases must be ${MINIMUM_AGE_DAYS} days old unless they fix a zero-day`
    case "zero_day_exception":
      return verdict.advisory === UPSTREAM_YANKED
        ? `exception ${label} allowed early because upstream yanked the release before it`
        : `exception ${label} allowed early for ${verdict.advisory}`
    case "unknown_release_date":
      return verdict.entry.kind === "unverified"
        ? `UNKNOWN   ${label} comes from a source the check cannot date; use a registry release or add a zero-day exception`
        : `UNKNOWN   ${label} has no release date the check could confirm`
  }
}

export const KINDS: readonly EntryKind[] = ["npm", "crate", "action", "image", "tool", "provider", "unverified"]
