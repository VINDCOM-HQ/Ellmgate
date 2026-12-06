#!/usr/bin/env bun

import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { generateNotices, staleOutputs } from "@ellmgate-ai/script/notices"

type Options = { readonly check: boolean; readonly out: string; readonly only: readonly string[] | undefined }

function parseArgs(argv: readonly string[]): Options {
  const value = (flag: string) => {
    const index = argv.indexOf(flag)
    return index === -1 ? undefined : argv[index + 1]
  }
  const known = new Set(["--check", "--out", "--only"])
  const unknown = argv.filter((arg, index) => arg.startsWith("--") && !known.has(arg) && argv[index - 1] !== "--out")
  if (unknown.length > 0) throw new Error(`unknown option: ${unknown.join(", ")}`)
  const only = value("--only")
  return {
    check: argv.includes("--check"),
    out: path.resolve(value("--out") ?? REPO_ROOT),
    only: only === undefined ? undefined : only.split(",").filter((id) => id !== ""),
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const outputs = await generateNotices(REPO_ROOT, { only: options.only })
  if (options.check) {
    const stale = staleOutputs(REPO_ROOT, outputs)
    if (stale.length > 0) {
      process.stderr.write(
        `Third-party notices are out of date. Run \`bun scripts/third-party-notices.ts\` and commit:\n${stale.map((file) => `  ${file}`).join("\n")}\n`,
      )
      process.exit(1)
    }
    process.stdout.write(`Third-party notices are current (${outputs.length} files).\n`)
    return
  }
  for (const output of outputs) {
    const target = path.join(options.out, output.path)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, output.content)
    process.stdout.write(`wrote ${output.path} (${Math.round(output.content.length / 1024)} KiB)\n`)
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`third-party-notices: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
