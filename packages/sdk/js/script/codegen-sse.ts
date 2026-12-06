import { readdir, rm } from "node:fs/promises"
import path from "node:path"

export const GENERATED_SSE_RUNTIME = "core/serverSentEvents.gen.ts"
export const SHARED_SSE_RUNTIME_IMPORT = "../../engine-event-stream.js"

const GENERATED_SSE_IMPORT = /(["'])\.\.\/core\/serverSentEvents\.gen\.js\1/g
const RUNTIME_IMPORTERS = ["client/client.gen.ts", "client/types.gen.ts"] as const
const RUNTIME_MARKER = "serverSentEvents.gen"

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
}

async function redirectImport(generatedDir: string, relative: string): Promise<void> {
  const file = path.join(generatedDir, relative)
  const text = await Bun.file(file).text()
  const redirected = text.replace(GENERATED_SSE_IMPORT, `"${SHARED_SSE_RUNTIME_IMPORT}"`)
  if (redirected === text) throw new Error(`${relative} no longer imports the generated SSE runtime`)
  await Bun.write(file, redirected)
}

export async function useSharedSseRuntime(generatedDir: string): Promise<void> {
  const runtime = path.join(generatedDir, GENERATED_SSE_RUNTIME)
  if (!(await Bun.file(runtime).exists())) throw new Error(`the generator did not emit ${GENERATED_SSE_RUNTIME}`)
  await rm(runtime)
  for (const relative of RUNTIME_IMPORTERS) await redirectImport(generatedDir, relative)
  const remaining = await Promise.all(
    (await filesUnder(generatedDir)).map(async (relative) => ({
      relative,
      text: await Bun.file(path.join(generatedDir, relative)).text(),
    })),
  )
  const strays = remaining.filter(({ text }) => text.includes(RUNTIME_MARKER)).map(({ relative }) => relative)
  if (strays.length > 0) throw new Error(`generated files still use the generated SSE runtime: ${strays.join(", ")}`)
}
