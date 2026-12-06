import { readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { z } from "zod"
import { rawGitHubUrl, SourcesLock } from "../src/build/lock"
import { downloadBytes } from "../src/build/node-io"
import { sha256Hex } from "../src/hash"

const PACKAGE_ROOT = resolve(import.meta.dir, "..")
const LOCK_PATH = join(PACKAGE_ROOT, "sources.lock.json")
const API_PREFIX = "https://api.github.com/repos/"

const RepositoryInfo = z.object({ default_branch: z.string().min(1) })
const CommitInfo = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  commit: z.object({ committer: z.object({ date: z.string().datetime() }) }),
})

async function githubJson(path: string): Promise<unknown> {
  const url = `${API_PREFIX}${path}`
  const token = process.env.GITHUB_TOKEN
  const response = await fetch(url, {
    redirect: "error",
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "ellmgate-web-categories-refresh",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!response.ok) throw new Error(`GitHub API request failed (${response.status}) for ${url}`)
  return response.json()
}

async function latestCommit(repo: string): Promise<{ sha: string; date: string }> {
  const info = RepositoryInfo.parse(await githubJson(repo))
  const commit = CommitInfo.parse(await githubJson(`${repo}/commits/${encodeURIComponent(info.default_branch)}`))
  return { sha: commit.sha, date: commit.commit.committer.date.replace(/\.\d+Z$/, "Z") }
}

function nextSnapshot(previous: SourcesLock["snapshot"], today: string): SourcesLock["snapshot"] {
  return today > previous.date ? { date: today, revision: 1 } : { date: previous.date, revision: previous.revision + 1 }
}

async function main(): Promise<void> {
  const lock = SourcesLock.parse(JSON.parse(await readFile(LOCK_PATH, "utf8")))
  const lines: string[] = []
  const repositories = await Promise.all(
    lock.repositories.map(async (repository) => {
      const latest = await latestCommit(repository.repo)
      const licence = await downloadBytes(rawGitHubUrl(repository.repo, latest.sha, repository.licenceFile.path))
      if (sha256Hex(licence) !== repository.licenceFile.sha256) {
        throw new Error(
          `${repository.name} changed its licence file at ${latest.sha}; review the new licence before refreshing`,
        )
      }
      lines.push(`${repository.name}: ${repository.commit.slice(0, 12)} -> ${latest.sha.slice(0, 12)}`)
      return { ...repository, commit: latest.sha, committedAt: latest.date }
    }),
  )
  const lists = await Promise.all(
    lock.lists.map(async (list) => {
      const repository = repositories.find((candidate) => candidate.id === list.repository)
      if (!repository) throw new Error(`Unknown repository ${list.repository}`)
      const bytes = await downloadBytes(rawGitHubUrl(repository.repo, repository.commit, list.path))
      return { ...list, sha256: sha256Hex(bytes) }
    }),
  )
  const psl = lock.publicSuffixList
  const pslLatest = await latestCommit(psl.repo)
  const pslLicence = await downloadBytes(rawGitHubUrl(psl.repo, pslLatest.sha, "LICENSE"))
  const localPslLicence = await readFile(join(PACKAGE_ROOT, psl.licenceCopy))
  if (sha256Hex(pslLicence) !== sha256Hex(localPslLicence)) {
    throw new Error("The Public Suffix List licence file changed; review it before refreshing")
  }
  const pslBytes = await downloadBytes(rawGitHubUrl(psl.repo, pslLatest.sha, psl.path))
  await writeFile(join(PACKAGE_ROOT, psl.file), pslBytes)
  lines.push(`Public Suffix List: ${psl.commit.slice(0, 12)} -> ${pslLatest.sha.slice(0, 12)}`)
  const today = new Date().toISOString().slice(0, 10)
  const next = SourcesLock.parse({
    ...lock,
    snapshot: nextSnapshot(lock.snapshot, today),
    repositories,
    lists,
    publicSuffixList: { ...psl, commit: pslLatest.sha, sha256: sha256Hex(pslBytes) },
  })
  await writeFile(LOCK_PATH, `${JSON.stringify(next, null, 2)}\n`)
  process.stdout.write(`${lines.join("\n")}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
