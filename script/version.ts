#!/usr/bin/env bun

import { $ } from "bun"
import { appendFile } from "node:fs/promises"
import path from "node:path"
import { loadReleaseContext } from "@ellmgate-ai/script"

const FALLBACK_BODY = "No notable changes"
const FALLBACK_BASE = "HEAD~20"
const TAG_PATTERN = "ellmgate-v*"

async function aiNotes(): Promise<string[]> {
  const { buildNotes, getLatestRelease } = await import("./changelog")
  return buildNotes(await getLatestRelease(), "HEAD")
}

async function lastTagOrFallback(): Promise<string> {
  const described = await $`git describe --tags --abbrev=0 --match ${TAG_PATTERN}`.nothrow().quiet()
  const tag = described.exitCode === 0 ? described.stdout.toString().trim() : ""
  return tag || FALLBACK_BASE
}

async function gitLogNotes(): Promise<string[]> {
  const base = await lastTagOrFallback()
  const log = await $`git log ${`${base}..HEAD`} --format=%s --no-merges`.nothrow().quiet()
  if (log.exitCode !== 0) return []
  return log.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((subject) => `- ${subject}`)
}

async function releaseBody(): Promise<string> {
  try {
    const notes = await aiNotes()
    return notes.length > 0 ? notes.join("\n") : FALLBACK_BODY
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error"
    process.stdout.write(`AI changelog generation unavailable (${reason}), using git log\n`)
    const lines = await gitLogNotes()
    return lines.length > 0 ? lines.join("\n") : FALLBACK_BODY
  }
}

async function draftRelease(tag: string): Promise<string[]> {
  const notesFile = path.join(process.env.RUNNER_TEMP ?? "/tmp", "ellmgate-release-notes.txt")
  await Bun.write(notesFile, await releaseBody())
  await $`gh release create ${tag} --draft --title ${tag} --notes-file ${notesFile}`
  const draft = (await $`gh release view ${tag} --json tagName,databaseId`.json()) as {
    tagName: string
    databaseId: number
  }
  return [`release=${draft.databaseId}`, `tag=${draft.tagName}`]
}

async function main(): Promise<void> {
  const release = await loadReleaseContext()
  const releaseOutputs = release.preview ? [] : await draftRelease(release.tag)
  const outputs = [`version=${release.version}`, ...releaseOutputs]
  const outputFile = process.env.GITHUB_OUTPUT
  if (outputFile) await appendFile(outputFile, `${outputs.join("\n")}\n`)
}

await main()
process.exit(0)
