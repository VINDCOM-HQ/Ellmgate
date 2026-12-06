import { closeSync, openSync, writeFileSync, writeSync } from "node:fs"
import { z } from "zod"
import { pumpToFile, servicePidFile, spawnHidden } from "./hidden-spawn"

const LaunchArgs = z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]).rest(z.string())

function inheritedEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  )
}

async function launch(): Promise<number> {
  const [logFile, cwd, ...argv] = LaunchArgs.parse(process.argv.slice(2))
  const log = openSync(logFile, "a")
  try {
    const child = spawnHidden(argv, { cwd, env: inheritedEnv() })
    writeFileSync(servicePidFile(logFile), String(child.pid))
    await Promise.all([pumpToFile(child.stdout, log), pumpToFile(child.stderr, log)])
    return await child.exited
  } catch (error) {
    writeSync(log, `hidden launch failed: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  } finally {
    closeSync(log)
  }
}

process.exitCode = await launch()
