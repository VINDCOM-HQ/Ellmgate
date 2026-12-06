#!/usr/bin/env bun

import { $ } from "bun"
import {
  connectEngine,
  type EngineApi,
  type SessionMessage,
  type ToolRuleSet,
  type TurnAccepted,
} from "@ellmgate-ai/sdk"
import { startEngine, type EngineProcess } from "@ellmgate-ai/sdk/engine-process"
import { latestReleasedVersion, productTags, RELEASE_MAINTAINERS } from "@ellmgate-ai/script"
import {
  WATCHED_PATHS,
  areasOfFiles,
  asRef,
  asTag,
  bulletFor,
  collectContributors,
  dropRevertedPairs,
  firstLine,
  inBatches,
  isHiddenTitle,
  renderSections,
  renderThanks,
  stripTagPrefix,
  type ChangeEntry,
  type ContributorCommit,
} from "./changelog-notes"
import { CHANGELOG_USAGE, readChangelogRange } from "./changelog-flags"

const REPOSITORY = "VINDCOM-HQ/ellmgate"
const SUMMARY_BATCH = 10
const SUMMARY_TIMEOUT_MS = 120_000
const SUMMARY_MODEL = { providerId: "ellmgate", modelId: "claude-sonnet-4-5" }

type Engine = { client: EngineApi; process: EngineProcess }
type ComparedCommit = { sha: string; login: string | null; message: string }

const say = (text: string) => process.stdout.write(`${text}\n`)

export async function getLatestRelease(skip?: string): Promise<string> {
  const excluded = skip ? asTag(stripTagPrefix(skip)) : undefined
  const tags = (await productTags()).filter((tag) => tag !== excluded)
  const latest = latestReleasedVersion(tags)
  if (!latest) throw new Error("No ellmgate-v release tag yet")
  return latest
}

async function compareCommits(from: string, to: string): Promise<ComparedCommit[]> {
  const endpoint = `/repos/${REPOSITORY}/compare/${asTag(from)}...${asRef(to)}`
  const query = ".commits[] | {sha: .sha, login: .author.login, message: .commit.message}"
  const raw = await $`gh api ${endpoint} --jq ${query}`.text()
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ComparedCommit)
}

async function touchedHashes(from: string, to: string): Promise<string[]> {
  const range = `${asTag(from)}..${asRef(to)}`
  const log = await $`git log ${range} --format=%H -- ${[...WATCHED_PATHS]}`.text()
  return log.split("\n").filter(Boolean)
}

async function filesOf(hash: string): Promise<string[]> {
  const listing = await $`git diff-tree --no-commit-id --name-only -r ${hash}`.text()
  return listing.split("\n").filter(Boolean)
}

async function toEntry(hash: string, commit: ComparedCommit | undefined): Promise<ChangeEntry | undefined> {
  if (!commit) return undefined
  const message = firstLine(commit.message)
  if (isHiddenTitle(message)) return undefined
  const areas = areasOfFiles(await filesOf(hash))
  if (areas.size === 0) return undefined
  return { hash: hash.slice(0, 7), author: commit.login, message, areas }
}

export async function getCommits(from: string, to: string): Promise<ChangeEntry[]> {
  const bySha = new Map((await compareCommits(from, to)).map((commit) => [commit.sha, commit]))
  const hashes = await touchedHashes(from, to)
  const entries = await hashes.reduce<Promise<ChangeEntry[]>>(async (pending, hash) => {
    const collected = await pending
    const entry = await toEntry(hash, bySha.get(hash))
    return entry ? [...collected, entry] : collected
  }, Promise.resolve([]))
  return dropRevertedPairs(entries)
}

const RELEASE_NOTE_RULES = [
  "You write one release-note line for an Ellmgate release from the commit subject below.",
  "Reply with that line and nothing else: no quotes, bullets, headings or explanation.",
  "Open with a capital letter and say what changed for the people who run or use Ellmgate.",
  "Drop conventional-commit labels such as feat, fix or chore, scopes in brackets and issue numbers.",
  "Keep the original meaning; when the subject already reads well, only tidy spelling and grammar.",
  "Stay under about fifteen words.",
] as const

function summaryPrompt(subject: string): string {
  return [...RELEASE_NOTE_RULES, "", `Commit subject: ${subject}`].join("\n")
}

const DENY_ALL_TOOLS: ToolRuleSet = [{ permission: "*", pattern: "*", effect: "deny" }]
const REPLY_POLL_MS = 1_000

function replyTextOf(message: SessionMessage | undefined, promptId: string): string | undefined {
  if (message?.role !== "assistant" || message.parentId !== promptId || !message.completedAt) return undefined
  const texts = (message.blocks ?? []).flatMap((block) => (block.type === "text" ? [block.text] : []))
  return texts.join("").trim() || undefined
}

async function waitForReply(engine: Engine, accepted: TurnAccepted, deadline: number): Promise<string | undefined> {
  if (Date.now() > deadline) return undefined
  const page = await engine.client.listMessages({ sessionId: accepted.sessionId, limit: 1 })
  const reply = replyTextOf(page.data?.data[0], accepted.messageId)
  if (reply !== undefined) return reply
  await Bun.sleep(REPLY_POLL_MS)
  return waitForReply(engine, accepted, deadline)
}

async function summarise(engine: Engine, message: string): Promise<string> {
  say(`drafting note for: ${message}`)
  const session = await engine.client.createSession({
    createSessionRequest: { title: "Release note", toolRules: DENY_ALL_TOOLS },
  })
  const sessionId = session.data?.data.id
  if (!sessionId) return message
  const started = await engine.client.startTurn({
    sessionId,
    sendMessageRequest: { model: SUMMARY_MODEL, blocks: [{ type: "text", text: summaryPrompt(message) }] },
  })
  const accepted = started.data?.data
  if (!accepted) return message
  const reply = await waitForReply(engine, accepted, Date.now() + SUMMARY_TIMEOUT_MS)
  return reply ?? message
}

async function summariseBatch(engine: Engine, batch: readonly ChangeEntry[]): Promise<string[]> {
  return Promise.all(batch.map((entry) => summarise(engine, entry.message)))
}

export async function generateChangelog(entries: readonly ChangeEntry[], engine: Engine): Promise<string[]> {
  const summaries = await inBatches(entries, SUMMARY_BATCH).reduce<Promise<string[]>>(
    async (pending, batch) => [...(await pending), ...(await summariseBatch(engine, batch))],
    Promise.resolve([]),
  )
  return renderSections(entries, summaries, RELEASE_MAINTAINERS)
}

export async function getContributors(from: string, to: string): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const commits: ContributorCommit[] = await compareCommits(from, to)
  return collectContributors(commits, RELEASE_MAINTAINERS)
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError"
}

async function startSummaryEngine(): Promise<Engine> {
  const launched = await startEngine({ port: 0 })
  const client = connectEngine({ baseUrl: launched.url, headers: { authorization: launched.authorization } })
  return { client, process: launched }
}

async function summarisedOrRaw(entries: readonly ChangeEntry[]): Promise<string[]> {
  const engine = await startSummaryEngine()
  try {
    const lines = await generateChangelog(entries, engine)
    say(["Drafted release notes:", ...lines, ""].join("\n"))
    return lines
  } catch (error) {
    if (!isTimeout(error)) throw error
    say("The summary engine took too long; falling back to commit subjects")
    return entries.map((entry) => bulletFor(entry.message, entry.author, RELEASE_MAINTAINERS))
  } finally {
    engine.process.stop()
  }
}

export async function buildNotes(from: string, to: string): Promise<string[]> {
  const entries = await getCommits(from, to)
  if (entries.length === 0) return []
  say(`collecting changes after ${from}`)
  const notes = await summarisedOrRaw(entries)
  say("release notes drafted")
  return [...notes, ...renderThanks(await getContributors(from, to))]
}

async function main(): Promise<void> {
  const range = readChangelogRange(Bun.argv.slice(2))
  if (range.wantsHelp) {
    say(CHANGELOG_USAGE)
    return
  }
  const until = range.until
  const since = range.since ?? (await getLatestRelease())
  say(`Release notes for ${asTag(since)}..${until}\n`)
  const notes = await buildNotes(since, until)
  say(["", "Release notes:", ...notes].join("\n"))
}

if (import.meta.main) await main()
