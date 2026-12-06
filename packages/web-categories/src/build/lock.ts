import { z } from "zod"
import { CategoryId } from "../categories"

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const Commit = z.string().regex(/^[0-9a-f]{40}$/)
const RepoName = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
const RepoPath = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/)
  .refine((value) => !value.split("/").includes(".."), "path traversal")
const LocalPath = RepoPath

export const SourceFormat = z.enum(["hosts", "domains"])
export type SourceFormat = z.infer<typeof SourceFormat>

export const Repository = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    repo: RepoName,
    commit: Commit,
    committedAt: z.string().datetime(),
    licence: z.enum(["Unlicense", "MIT"]),
    licenceFile: z
      .object({
        path: RepoPath,
        sha256: Sha256,
        copy: LocalPath,
      })
      .strict(),
    provenance: z.string().min(1),
  })
  .strict()
export type Repository = z.infer<typeof Repository>

export const ListSource = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    repository: z.string(),
    path: RepoPath,
    format: SourceFormat,
    category: CategoryId,
    sha256: Sha256,
  })
  .strict()
export type ListSource = z.infer<typeof ListSource>

export const SourcesLock = z
  .object({
    snapshot: z
      .object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        revision: z.number().int().min(1).max(99),
      })
      .strict(),
    repositories: z.array(Repository).min(1),
    lists: z.array(ListSource).min(1),
    publicSuffixList: z
      .object({
        repo: RepoName,
        commit: Commit,
        path: RepoPath,
        file: LocalPath,
        sha256: Sha256,
        licence: z.literal("MPL-2.0"),
        licenceCopy: LocalPath,
      })
      .strict(),
    wikidata: z
      .object({
        licence: z.literal("CC0-1.0"),
        endpoint: z.string().url(),
        query: z.string().min(1),
        retrievedAt: z.string().datetime(),
        seed: LocalPath,
        sha256: Sha256,
      })
      .strict(),
  })
  .strict()
  .superRefine((lock, context) => {
    const repositoryIds = new Set(lock.repositories.map((repository) => repository.id))
    lock.lists.forEach((list, index) => {
      if (!repositoryIds.has(list.repository)) {
        context.addIssue({ code: "custom", path: ["lists", index, "repository"], message: "unknown repository" })
      }
    })
    const listIds = lock.lists.map((list) => list.id)
    if (new Set(listIds).size !== listIds.length) {
      context.addIssue({ code: "custom", path: ["lists"], message: "duplicate list id" })
    }
  })
export type SourcesLock = z.infer<typeof SourcesLock>

export function rawGitHubUrl(repo: string, commit: string, path: string): string {
  return `https://raw.githubusercontent.com/${repo}/${commit}/${path}`
}

export function repositoryOf(lock: SourcesLock, list: ListSource): Repository {
  const repository = lock.repositories.find((candidate) => candidate.id === list.repository)
  if (!repository) throw new Error(`Unknown repository ${list.repository}`)
  return repository
}
