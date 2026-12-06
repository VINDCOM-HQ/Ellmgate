import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../../packages/platform-core/src/testing/scratch-dir"
import { admin, CONTEXT, engine, record, sleep } from "./lib"
import { engineTurn } from "./wire"

const BACKUPS = join(
  CONTEXT.engine_managed_dir,
  "..",
  "home",
  "Library",
  "Application Support",
  "ellmgate",
  "agents-md",
  "backups",
)
const ORIGINAL = "# Team rules\n\nThe team's own AGENTS.md.\n"
const FIRST = "# Organisation rules\n\nAlways write tests first.\n"
const SECOND = "# Organisation rules\n\nAlways write tests first.\nPrefer small pull requests.\n"

function prepareRepos(repo: string, plain: string): void {
  mkdirSync(repo)
  mkdirSync(plain)
  execFileSync("git", ["init", "-q", repo])
  writeFileSync(join(repo, "AGENTS.md"), ORIGINAL)
}

async function refreshAndTurn(directory: string, text: string): Promise<number> {
  await engine("POST", "/api/v1/provisioning/refreshes", undefined, directory)
  await sleep(2000)
  const created = await engine("POST", "/api/v1/sessions", {}, directory)
  const id = (created.json as { id?: string } | null)?.id
  if (!id) return created.status
  const reply = await engineTurn(id, text, CONTEXT.small_model, directory)
  await sleep(1500)
  return reply.status
}

function backupFiles(): string[] {
  if (!existsSync(BACKUPS)) return []
  return readdirSync(BACKUPS, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".AGENTS.md"))
}

function readRepo(repo: string): string {
  return existsSync(join(repo, "AGENTS.md")) ? readFileSync(join(repo, "AGENTS.md"), "utf8") : ""
}

export async function agentsMdChecks(): Promise<void> {
  const harness = createScratchDirSync("agents-md-harness")
  try {
    await runAgentsMdChecks(join(harness.path, "agents-md-repo"), join(harness.path, "agents-md-plain"))
  } finally {
    removeScratchDirSync(harness)
  }
}

async function runAgentsMdChecks(repo: string, plain: string): Promise<void> {
  prepareRepos(repo, plain)
  const created = await admin("POST", "/api/v1/agents-md/templates", {
    name: "Live default",
    description: "live test",
    content: FIRST,
  })
  const templateId = (created.json as { data?: { id?: string } } | null)?.data?.id ?? ""
  const setDefault = await admin("PUT", "/api/v1/agents-md/default", { templateId })
  record(
    "template created and set as the organisation default",
    created.status < 300 && setDefault.status < 300 && templateId !== "",
    `create=${created.status} default=${setDefault.status}`,
  )

  const turn = await refreshAndTurn(repo, "agents md first turn")
  const written = readRepo(repo)
  record(
    "engine replaces the repo AGENTS.md with the assigned template",
    turn === 200 && written === FIRST,
    `turn=${turn} matches=${written === FIRST}`,
  )
  const backups = backupFiles()
  const backedUp = backups.some((name) => readFileSync(join(BACKUPS, name), "utf8") === ORIGINAL)
  record("the original AGENTS.md is backed up byte for byte", backedUp, `backups=${backups.length}`)

  const status = await engine("GET", "/api/v1/workspace/instructions", undefined, repo)
  record(
    "engine status route reports the sync without template content",
    status.status === 200 && !status.text.includes("Always write tests first"),
    `status=${status.status}`,
  )

  writeFileSync(join(repo, "AGENTS.md"), "user edit\n")
  const updated = await admin("PUT", `/api/v1/agents-md/templates/${templateId}`, {
    name: "Live default",
    description: "live test",
    content: SECOND,
  })
  const turnTwo = await refreshAndTurn(repo, "agents md second turn")
  record(
    "an admin edit is synced over a user edit",
    updated.status < 300 && turnTwo === 200 && readRepo(repo) === SECOND,
    `update=${updated.status} turn=${turnTwo} matches=${readRepo(repo) === SECOND}`,
  )
  record(
    "the user edit is backed up before being replaced",
    backupFiles().some((name) => readFileSync(join(BACKUPS, name), "utf8") === "user edit\n"),
    `backups=${backupFiles().length}`,
  )

  const plainTurn = await refreshAndTurn(plain, "agents md plain dir")
  record(
    "a non-git directory is left untouched",
    plainTurn === 200 && !existsSync(join(plain, "AGENTS.md")),
    `turn=${plainTurn}`,
  )

  const cleared = await admin("PUT", "/api/v1/agents-md/default", { templateId: null })
  const turnThree = await refreshAndTurn(repo, "agents md after removal")
  record(
    "removing the assignment leaves the file in place",
    cleared.status < 300 && turnThree === 200 && readRepo(repo) === SECOND,
    `clear=${cleared.status} turn=${turnThree} matches=${readRepo(repo) === SECOND}`,
  )

  await admin("DELETE", `/api/v1/agents-md/templates/${templateId}`)
}
