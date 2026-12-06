import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"

export type RunOptions = {
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
}

export async function run(command: readonly string[], options: RunOptions): Promise<void> {
  const child = Bun.spawn([...command], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await child.exited
  if (code !== 0) throw new Error(`${command.join(" ")} exited with ${code}`)
}

export async function sha256Of(file: string): Promise<string> {
  const bytes = await Bun.file(file).arrayBuffer()
  return createHash("sha256").update(new Uint8Array(bytes)).digest("hex")
}

export async function writeChecksum(file: string): Promise<string> {
  const digest = await sha256Of(file)
  const line = `${digest}  ${path.basename(file)}\n`
  await writeFile(`${file}.sha256`, line)
  return digest
}

export function report(message: string): void {
  process.stdout.write(`${message}\n`)
}
